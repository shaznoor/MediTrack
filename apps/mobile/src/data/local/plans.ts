/**
 * The history of plans on this phone, and the doses worked out from it. Every
 * function works inside a job of the local database, so a change and its plan
 * are saved together. Design: docs/PHASE_7_DESIGN.md §2 and §6.
 */
import type { ISODateTime, PlannedOccurrence, PlanRevision, UUID } from '@meditrack/types';

import { dueDoses, medicationPlan, samePlan, schedulePlan, type TrackingStart } from '../../domain/doses';
import { effectiveTimezone, type TimezoneContext } from '../../domain/schedule';
import type { Reader, Writer } from './database';
import { findMedications, findSchedules, upsert, type Context, type Kept } from './store';
import { rewindDue, SHIFT } from './unsent-plans';

const HOUR = 3_600_000;
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The home timezone from the stored profile, and the one this phone is in. */
export async function zonesOf(r: Reader, ctx: Pick<Context, 'zone'>): Promise<TimezoneContext> {
  const device = ctx.zone ?? deviceZone();
  const profile = await r.get<{ home_timezone: string }>('SELECT home_timezone FROM profile');
  return { home: profile?.home_timezone ?? device, device };
}

// ---- Plans --------------------------------------------------------------------

interface PlanRow {
  entity: PlanRevision['entity'];
  entity_id: UUID;
  medication_id: UUID;
  version: number | null;
  part: number;
  valid_from: ISODateTime;
  zone: string;
  content: string;
}
/** In the order they were made here, which is what `domain/doses` expects of unsent ones. */
export async function readPlans(r: Reader, where = '1 = 1', ...values: string[]): Promise<PlanRevision[]> {
  const rows = await r.all<PlanRow>(
    `SELECT entity, entity_id, medication_id, version, part, valid_from, zone, content
     FROM plan_revisions WHERE ${where} ORDER BY row_id`,
    ...values,
  );
  return rows.map(
    (p) =>
      ({
        entity: p.entity,
        entityId: p.entity_id,
        medicationId: p.medication_id,
        version: p.version,
        part: p.part,
        validFrom: p.valid_from,
        zone: p.zone,
        content: JSON.parse(p.content),
      }) as PlanRevision,
  );
}

const planOf = (r: Kept) => (r.entity === 'medication' ? medicationPlan(r.local) : schedulePlan(r.local));

/** The newest plan of a record: the last one made here, or else the server's last. */
const newestPlan = (r: Reader, entity: Kept['entity'], id: UUID) =>
  r.get<{ content: string }>(
    `SELECT content FROM plan_revisions WHERE entity = ? AND entity_id = ?
     ORDER BY version IS NULL DESC, CASE WHEN version IS NULL THEN row_id END DESC, version DESC, part = 0 DESC, part DESC
     LIMIT 1`,
    entity,
    id,
  );

async function addPlan(w: Writer, zones: TimezoneContext, r: Kept, validFrom: ISODateTime): Promise<void> {
  const zone = r.entity === 'schedule' ? effectiveTimezone(r.local.timezoneMode, zones) : zones.device;
  await w.run(
    `INSERT INTO plan_revisions (user_id, entity, entity_id, medication_id, valid_from, zone, content, local_revision)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    r.local.userId,
    r.entity,
    r.local.id,
    r.entity === 'schedule' ? r.local.medicationId : r.local.id,
    validFrom,
    zone,
    JSON.stringify(planOf(r)),
    r.revision,
  );
}

/**
 * After a change by the user, in the same transaction: every record written in
 * it whose plan is another one now gets a new plan from this moment on. Asked of
 * the database, so no operation has to remember it.
 */
export async function notePlans(
  w: Writer,
  ctx: Context,
  /** After a decision: records that now say what the server says keep the server's plans. */
  { onlyWaiting = false } = {},
): Promise<void> {
  const touched: Kept[] = [
    ...(await findMedications(w, 'r.changed_at = ?', ctx.at)),
    ...(await findSchedules(w, 'r.changed_at = ?', ctx.at)),
  ];
  const zones = await zonesOf(w, ctx);
  for (const r of touched) {
    if (onlyWaiting && !r.entry) continue;
    const newest = await newestPlan(w, r.entity, r.local.id);
    if (!newest || !samePlan(JSON.parse(newest.content), planOf(r))) await addPlan(w, zones, r, ctx.at);
  }
}

/** What `sync_plan_step` is told about a change: when it was made, and the plans before it that were never sent. */
export interface PlanClaim {
  at: ISODateTime;
  zone: string;
  earlier: { at: ISODateTime; zone: string; content: object }[];
}

/**
 * The plans that go with a step. `record` is what the server will hold, which
 * can be less than what is stored here: an archive waits until the edit is
 * saved. The rows are returned to be noted as sent.
 */
export async function claimFor(
  r: Reader,
  ctx: Context,
  kept: Kept,
  record: Kept['local'],
): Promise<{ claim: PlanClaim; rows: number[] }> {
  const all = await r.all<{ row_id: number; valid_from: string; zone: string; content: string }>(
    `SELECT row_id, valid_from, zone, content FROM plan_revisions
     WHERE entity = ? AND entity_id = ? AND version IS NULL ORDER BY row_id`,
    kept.entity,
    kept.local.id,
  );
  const plan = (x: { content: string }) => JSON.parse(x.content) as ReturnType<typeof planOf>;
  const asPlan = (x: Kept['local'] | null) => x && planOf({ ...kept, local: x } as Kept);
  // The first plan here may be the one the server has already.
  const base = asPlan(kept.base);
  const news = all.slice(base ? Math.max(0, all.findIndex((x) => !samePlan(plan(x), base))) : 0);
  const target = asPlan(record)!;
  const last = news.findLastIndex((x) => samePlan(plan(x), target));
  if (last < 0) {
    const first = news[0];
    const zones = await zonesOf(r, ctx);
    return { claim: { at: first?.valid_from ?? kept.local.updatedAt, zone: first?.zone ?? zones.device, earlier: [] }, rows: [] };
  }
  const sent = news.slice(0, last + 1);
  return {
    claim: {
      at: sent[last]!.valid_from,
      zone: sent[last]!.zone,
      // The server takes 100. Of more than that, the oldest are left out.
      earlier: sent.slice(0, -1).slice(-100).map((x) => ({ at: x.valid_from, zone: x.zone, content: plan(x) })),
    },
    rows: sent.slice(-101).map((x) => x.row_id),
  };
}

/** The server has them now: they get the numbers it gave them, and its own copies replace them with the next download. */
export async function notePlansSent(w: Writer, entity: Kept['entity'], id: UUID, rows: number[], version: number): Promise<void> {
  for (const [i, row] of rows.entries()) {
    await w.run(
      'UPDATE OR REPLACE plan_revisions SET version = ?, part = ? WHERE row_id = ? AND entity = ? AND entity_id = ? AND version IS NULL',
      version,
      i === rows.length - 1 ? 0 : i + 1,
      row,
      entity,
      id,
    );
  }
}

// ---- Tracking ---------------------------------------------------------------------

/**
 * Begins once. Doses still within the limit count already; nothing earlier
 * does. Records without a plan get the one they have now as their first.
 */
async function startTracking(w: Writer, ctx: Context, zones: TimezoneContext, limitMinutes: number): Promise<void> {
  const from = new Date(Date.parse(ctx.at) - limitMinutes * 60_000).toISOString();
  await w.run('UPDATE meta SET tracking_from = ?, tracking_zone = ?', from, zones.device);
  const missing = (entity: Kept['entity']) =>
    `NOT EXISTS (SELECT 1 FROM plan_revisions p WHERE p.entity = '${entity}' AND p.entity_id = r.id)`;
  for (const r of [
    ...(await findMedications(w, missing('medication'))),
    ...(await findSchedules(w, missing('schedule'))),
  ]) {
    // Changed offline before this version of the app, and not sent yet: the time is still known.
    const changed = r.entry
      ? await w.get<{ at: string }>(
          `SELECT changed_at AS at FROM ${r.entity === 'medication' ? 'medications' : 'medication_schedules'} WHERE id = ?`,
          r.local.id,
        )
      : null;
    await addPlan(w, zones, r, changed && changed.at > from ? changed.at : from);
  }
}

// ---- Due doses ----------------------------------------------------------------------

/** How far back a new timezone matters for doses that may still be open. */
const RECENT = 72 * HOUR;

interface DueRow {
  occurrence_id: UUID;
  medication_id: UUID;
  schedule_slot_id: UUID;
  scheduled_local_date: string;
  scheduled_local_time: string;
  timezone: string;
  scheduled_at: string;
  medication_name: string;
  dosage_amount: number | null;
  dosage_unit: string | null;
  form: PlannedOccurrence['form'];
  slot_label: string | null;
}
export const plannedFromRow = (r: DueRow): PlannedOccurrence => ({
  occurrenceId: r.occurrence_id,
  medicationId: r.medication_id,
  scheduleSlotId: r.schedule_slot_id,
  scheduledLocalDate: r.scheduled_local_date,
  scheduledLocalTime: r.scheduled_local_time,
  timezone: r.timezone,
  scheduledAt: r.scheduled_at,
  medicationName: r.medication_name,
  dosageAmount: r.dosage_amount,
  dosageUnit: r.dosage_unit,
  form: r.form,
  slotLabel: r.slot_label,
});
export const plannedToRow = (d: PlannedOccurrence) => ({
  occurrence_id: d.occurrenceId,
  medication_id: d.medicationId,
  schedule_slot_id: d.scheduleSlotId,
  scheduled_local_date: d.scheduledLocalDate,
  scheduled_local_time: d.scheduledLocalTime,
  timezone: d.timezone,
  scheduled_at: d.scheduledAt,
  medication_name: d.medicationName,
  dosage_amount: d.dosageAmount,
  dosage_unit: d.dosageUnit,
  form: d.form,
  slot_label: d.slotLabel,
});

export interface DueState {
  zones: TimezoneContext;
  limitMinutes: number;
  tracking: TrackingStart;
  /** `due_doses` is complete up to here. */
  until: number;
  plans: PlanRevision[];
  /** Medications whose doses can't be worked out. */
  failed: UUID[];
}

/**
 * Brings `due_doses` up to now and starts tracking if it hasn't begun. Only the
 * time since the last call is worked out; what is there already stays.
 */
export async function refreshDue(w: Writer, ctx: Context): Promise<DueState> {
  const now = Date.parse(ctx.at);
  const zones = await zonesOf(w, ctx);
  const limitMinutes =
    (await w.get<{ n: number }>('SELECT grace_window_minutes AS n FROM profile'))?.n ?? 120;
  const readMeta = async () =>
    (await w.get<{ from: string | null; zone: string | null; until: string | null; zones: string | null }>(
      'SELECT tracking_from AS "from", tracking_zone AS zone, calculated_until AS until, calculated_zones AS zones FROM meta',
    ))!;
  let meta = await readMeta();
  if (!meta.from) await startTracking(w, ctx, zones, limitMinutes);
  // The clock was ahead and is right again, or the phone is in another timezone.
  if (meta.until && Date.parse(meta.until) > now) await rewindDue(w, now);
  const used = JSON.stringify([zones.home, zones.device]);
  const moved = meta.zones !== null && meta.zones !== used;
  if (moved) await rewindDue(w, now - RECENT);

  meta = await readMeta();
  const tracking = { from: meta.from!, zone: meta.zone! };
  const plans = await readPlans(w);
  const { doses, failed } = dueDoses({
    plans,
    tracking,
    zones,
    after: meta.until ? Date.parse(meta.until) - (moved ? SHIFT : 0) : undefined,
    until: now,
  });
  for (const d of doses) await upsert(w, 'due_doses', 'occurrence_id', plannedToRow(d));
  await w.run('UPDATE meta SET calculated_until = ?, calculated_zones = ?', ctx.at, used);
  return { zones, limitMinutes, tracking, until: now, plans, failed };
}
