/**
 * Stores a download, and the user's decision about a conflict. Each is one
 * transaction. Design: docs/PHASE_6_GATE2_DESIGN.md §6.6 and §7.
 */
import type { Medication, ScheduleWithSlots, UUID } from '@meditrack/types';

import {
  decidePull,
  isWorkLost,
  judge,
  judgeAfterArchive,
  judgeOtherSchedule,
} from '../../domain/sync/judge';
import { medicationRules, scheduleRules } from '../../domain/sync/records';
import { resolveMedication, resolveSchedule, type Choice } from '../../domain/sync/resolve';
import { medicationFromRow, type MedicationRow } from '../medication-repository';
import { scheduleFromRow, type ScheduleRow } from '../schedule-repository';
import type { LocalDatabase, Writer } from './database';
import {
  clearEntry,
  currentSchedule,
  deletedSchedule,
  fitSchedules,
  follow,
  forget,
  getConflict,
  getMedication,
  getSchedule,
  openConflict,
  pauseSchedule,
  replace,
  save,
  schedulesOf,
  type Context,
  type Kept,
  type KeptSchedule,
} from './store';

interface ProfileRow {
  id: UUID;
  display_name: string | null;
  avatar_url: string | null;
  home_timezone: string;
  timezone_mode: string;
  locale: string;
  show_med_name_on_notifications: boolean;
  grace_window_minutes: number;
  app_role: string;
  onboarding_completed_at: string | null;
  version: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

/** The answer of `pull_changes`. */
export interface Download {
  user_id: UUID;
  server_time: string;
  full: boolean;
  profile: ProfileRow | null;
  medications: MedicationRow[];
  schedules: ScheduleRow[];
}

/** The answer can't be used; nothing of it was stored. */
export class DownloadError extends Error {
  constructor(readonly reason: 'shape' | 'owner' | 'incomplete') {
    super(`download refused: ${reason}`);
    this.name = 'DownloadError';
  }
}

function check(data: unknown, ownerId: UUID): Download {
  const d = data as Partial<Download> | null;
  if (
    typeof d?.server_time !== 'string' ||
    typeof d.full !== 'boolean' ||
    !Array.isArray(d.medications) ||
    !Array.isArray(d.schedules) ||
    !d.schedules.every((s) => Array.isArray(s.slots))
  ) {
    throw new DownloadError('shape');
  }
  const owners = [d.user_id, ...d.medications.map((m) => m.user_id), ...d.schedules.map((s) => s.user_id)];
  if (owners.some((id) => id !== ownerId)) throw new DownloadError('owner');
  return d as Download;
}

const byMedication = (list: ScheduleWithSlots[]) => {
  const groups = new Map<UUID, ScheduleWithSlots[]>();
  for (const s of list) groups.set(s.medicationId, [...(groups.get(s.medicationId) ?? []), s]);
  return groups;
};

/**
 * Stores everything in a download, or nothing. Records with something waiting
 * are judged, never overwritten. Returns whether anything here changed.
 */
export function applyDownload(
  db: LocalDatabase,
  data: unknown,
  ctx: Context,
): Promise<{ changed: boolean }> {
  return db.write(async (w) => {
    const d = check(data, db.ownerId);
    const meta = await w.get<{ initial_sync_at: string | null }>('SELECT initial_sync_at FROM meta');
    // Only a complete list may end "not loaded yet".
    if (!meta!.initial_sync_at && !d.full) throw new DownloadError('incomplete');

    const before = await fingerprint(w);
    const schedules = byMedication(d.schedules.map(scheduleFromRow));
    const touched = new Set(schedules.keys());
    for (const row of d.medications) {
      touched.add(row.id);
      await applyMedication(w, ctx, medicationFromRow(row));
    }
    for (const id of touched) await applySchedules(w, ctx, id, schedules.get(id) ?? []);

    if (d.profile) await storeProfile(w, d.profile);
    await w.run(
      `UPDATE meta SET pull_cursor = ?, initial_sync_at = coalesce(initial_sync_at, ?),
         last_full_pull_at = CASE WHEN ? THEN ? ELSE last_full_pull_at END`,
      d.server_time,
      ctx.at,
      d.full ? 1 : 0,
      ctx.at,
    );
    if (d.full) await dropOldDeletions(w, ctx);
    return { changed: !meta!.initial_sync_at || before !== (await fingerprint(w)) };
  });
}

/** Changes whenever a record, conflict or the profile does. */
const fingerprint = async (w: Writer) =>
  JSON.stringify(
    await w.all(`SELECT
      (SELECT json_group_array(id || updated_at || local_revision || is_active || coalesce(deleted_at, '')) FROM medications) AS a,
      (SELECT json_group_array(id || updated_at || local_revision || is_active || effective_from || coalesce(deleted_at, '')) FROM medication_schedules) AS b,
      (SELECT json_group_array(entity_id || kind || server_version) FROM conflicts) AS c,
      (SELECT version || updated_at FROM profile) AS d`),
  );

async function applyMedication(w: Writer, ctx: Context, server: Medication): Promise<void> {
  const m = await getMedication(w, server.id);
  const action = decidePull(m, m?.revision ?? 0, server, medicationRules);
  switch (action.do) {
    case 'ignore':
      return;
    case 'insert':
      await save(w, ctx, { entity: 'medication', local: server, base: server, entry: null, revision: 1 });
      return;
    case 'replace': {
      if (isWorkLost(server, await schedulesOf(w, server.id))) {
        await openConflict(w, ctx, m!, 'edited_here_deleted_there', { record: server, other: null });
        return;
      }
      const archived = m!.local.isActive && !server.isActive && !server.deletedAt;
      await replace(w, ctx, m!, server);
      // A schedule changed here keeps its change, paused, as it would be on that device.
      if (archived) await pauseSchedule(w, ctx, server.id);
      return;
    }
    case 'refresh-conflict': {
      const c = (await getConflict<Medication>(w, 'medication', server.id))!;
      await openConflict(w, ctx, m!, judgedKind(m!, server) ?? c.kind, { record: server, other: null });
      return;
    }
    case 'delete-late-create':
      m!.base = server;
      await save(w, ctx, m!);
      return;
    case 'judge':
      await follow(w, ctx, m!, server, action.verdict);
  }
}

/** The question may have become another one, for example if the server's copy was deleted since. */
const judgedKind = (m: Kept, server: Medication) => {
  if (m.entity !== 'medication') return null;
  const v = judge(m, m.revision, server, medicationRules);
  return v.is === 'conflict' ? v.kind : null;
};

/** `all` = every schedule of this medication in the download. */
async function applySchedules(
  w: Writer,
  ctx: Context,
  medicationId: UUID,
  all: ScheduleWithSlots[],
): Promise<void> {
  const m = await getMedication(w, medicationId);
  if (!m) return; // Deleted before this phone ever saw it.
  const asked = await getConflict<Medication>(w, 'medication', medicationId);
  if (asked?.record?.deletedAt) return; // That decision covers the schedule.

  const other = all.find((s) => !s.deletedAt) ?? null;
  // Deletions first: there can be only one current schedule.
  for (const server of [...all].sort((a, b) => Number(!a.deletedAt) - Number(!b.deletedAt))) {
    const s = await getSchedule(w, server.id);
    const replacedBy = other?.id === server.id ? null : other;

    if (m.local.deletedAt) {
      // Goes with its medication; only the known server version follows.
      if (s) s.base = server;
      const kept: KeptSchedule = s ?? {
        entity: 'schedule', local: server, base: server, entry: null, revision: 1,
      };
      kept.local = deletedSchedule(kept.local, m.local.deletedAt);
      kept.entry = null;
      await storeAsIs(w, ctx, kept);
      continue;
    }
    if (s?.entry?.state === 'conflict') {
      const kind = replacedBy ? judgeOtherSchedule(s, replacedBy) : null;
      const verdict = judge(s, s.revision, server, scheduleRules);
      if (!kind && verdict.is === 'confirmed') await follow(w, ctx, s, server, verdict);
      else {
        const was = (await getConflict(w, 'schedule', server.id))!.kind;
        await openConflict(w, ctx, s, kind ?? (verdict.is === 'conflict' ? verdict.kind : was), {
          record: server,
          other: replacedBy,
        });
      }
      continue;
    }
    if (s?.entry && server.deletedAt && replacedBy) {
      const kind = judgeOtherSchedule(s, replacedBy);
      if (kind) {
        await openConflict(w, ctx, s, kind, { record: server, other: replacedBy });
        continue;
      }
    }

    const mine = server.deletedAt || s ? null : await currentSchedule(w, medicationId);
    if (mine) {
      const record = all.find((x) => x.id === mine.local.id) ?? null;
      if (mine.entry) {
        const before = await getConflict<ScheduleWithSlots>(w, 'schedule', mine.local.id);
        await openConflict(w, ctx, mine, judgeOtherSchedule(mine, server)!, {
          record: record ?? before?.record ?? null,
          other: server,
        });
        continue;
      }
      // Nothing waiting, and the server says another one is current: ours is gone there.
      mine.local = deletedSchedule(mine.local, server.updatedAt);
      mine.base = mine.local;
      await storeAsIs(w, ctx, mine);
    }

    const action = decidePull(s, s?.revision ?? 0, server, scheduleRules);
    switch (action.do) {
      case 'insert':
        await save(w, ctx, { entity: 'schedule', local: server, base: server, entry: null, revision: 1 });
        break;
      case 'replace':
        await replace(w, ctx, s!, server);
        break;
      case 'delete-late-create':
        s!.base = server;
        await save(w, ctx, s!);
        break;
      case 'judge': {
        // Paused there because the medication was archived: not a question for the user.
        const archive = !m.local.isActive && m.base && !m.base.isActive ? m.base : null;
        const verdict = archive ? judgeAfterArchive(s!, s!.revision, server, archive) : action.verdict;
        await follow(w, ctx, s!, server, verdict);
      }
    }
  }
  await fitSchedules(w, ctx, m.local);
}

/** For a schedule that has nothing to send whatever it says. */
async function storeAsIs(w: Writer, ctx: Context, s: KeptSchedule): Promise<void> {
  const base = s.base;
  // Saved as its own base first, so that no outbox entry is made; then the real base is noted.
  await clearEntry(w, s);
  await save(w, ctx, { ...s, base: s.local });
  if (base !== s.local) {
    await w.run(
      'UPDATE medication_schedules SET base_json = ?, base_version = ? WHERE id = ?',
      base && JSON.stringify(base),
      base && base.version,
      s.local.id,
    );
  }
}

const storeProfile = (w: Writer, p: ProfileRow) =>
  w.run(
    `INSERT OR REPLACE INTO profile (owner_id, display_name, avatar_url, home_timezone, timezone_mode, locale,
       show_med_name_on_notifications, grace_window_minutes, app_role, onboarding_completed_at, version,
       deleted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    p.id,
    p.display_name,
    p.avatar_url,
    p.home_timezone,
    p.timezone_mode,
    p.locale,
    p.show_med_name_on_notifications ? 1 : 0,
    p.grace_window_minutes,
    p.app_role,
    p.onboarding_completed_at,
    p.version,
    p.deleted_at,
    p.created_at,
    p.updated_at,
  );

const KEEP_DELETED_DAYS = 30;

/** Deleted rows are needed until every late answer is in; after a month they are only a risk. */
async function dropOldDeletions(w: Writer, ctx: Context): Promise<void> {
  const limit = new Date(Date.parse(ctx.at) - KEEP_DELETED_DAYS * 86_400_000).toISOString();
  const old = `SELECT s.id FROM medication_schedules s WHERE datetime(s.deleted_at) < datetime(?)
    AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.medication_id = s.medication_id)
    AND NOT EXISTS (SELECT 1 FROM conflicts c WHERE c.medication_id = s.medication_id)`;
  await w.run(`DELETE FROM schedule_slots WHERE schedule_id IN (${old})`, limit);
  await w.run(`DELETE FROM medication_schedules WHERE id IN (${old})`, limit);
  await w.run(
    `DELETE FROM medications WHERE datetime(deleted_at) < datetime(?)
       AND NOT EXISTS (SELECT 1 FROM medication_schedules s WHERE s.medication_id = medications.id)
       AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.medication_id = medications.id)
       AND NOT EXISTS (SELECT 1 FROM conflicts c WHERE c.medication_id = medications.id)`,
    limit,
  );
}

/**
 * Carries out the user's decision. `serverVersion` is the version they were
 * shown: if the server's copy has changed since, nothing happens and the answer
 * is 'changed', so they can look again.
 */
export function resolveConflict(
  db: LocalDatabase,
  { entity, id, choice, serverVersion }: { entity: Kept['entity']; id: UUID; choice: Choice; serverVersion: number },
  ctx: Context,
): Promise<'done' | 'changed'> {
  return db.write(async (w) => {
    const conflict = await getConflict(w, entity, id);
    if (!conflict || conflict.serverVersion !== serverVersion) return 'changed';

    let out;
    if (entity === 'medication') {
      const m = (await getMedication(w, id))!;
      const list = await schedulesOf(w, id);
      const s =
        list.find((x) => !x.local.deletedAt) ?? list.find((x) => x.base && !x.base.deletedAt) ?? null;
      out = resolveMedication(choice, m.local, conflict.record as Medication, s, ctx.newId);
    } else {
      const s = (await getSchedule(w, id))!;
      const current = await currentSchedule(w, s.local.medicationId);
      out = resolveSchedule(
        choice,
        s,
        conflict.record as ScheduleWithSlots | null,
        conflict.other,
        current && current.local.id !== id ? current.local : null,
        ctx.at,
        ctx.newId,
      );
    }

    for (const gone of out.forget) {
      const s = await getSchedule(w, gone);
      if (s) await forget(w, s);
    }
    for (const x of out.medications) {
      const old = await getMedication(w, x.local.id);
      if (old) await clearEntry(w, old);
      await save(w, ctx, { entity: 'medication', ...x, entry: null, revision: (old?.revision ?? 0) + 1 });
    }
    // Deleted ones first: only one may be current.
    for (const x of [...out.schedules].sort((a, b) => Number(!a.local.deletedAt) - Number(!b.local.deletedAt))) {
      const old = await getSchedule(w, x.local.id);
      if (old) await clearEntry(w, old);
      await save(w, ctx, { entity: 'schedule', ...x, entry: null, revision: (old?.revision ?? 0) + 1 });
    }
    const medicationIds = new Set([
      ...out.medications.map((x) => x.local.id),
      ...out.schedules.map((x) => x.local.medicationId),
    ]);
    for (const mid of medicationIds) {
      const m = await getMedication(w, mid);
      if (m) await fitSchedules(w, ctx, m.local);
    }
    return 'done';
  });
}
