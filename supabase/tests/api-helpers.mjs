/**
 * Shared by the Phase 7 API tests: requests as a signed-in person, and
 * fictional doses. TEST ONLY.
 */
import { randomUUID } from 'node:crypto';

import { loadTs } from '../../apps/mobile/scripts/tests/load-ts.mjs';

// The app's own code, so the server is tested against the ids and times phones really send.
const { scheduledOccurrenceId } = loadTs('src/domain/occurrence-id.ts');
const { resolveLocalTime } = loadTs('src/domain/timezone.ts');

export const iso = (ms) => new Date(ms).toISOString();
export const momentOf = (date, time, zone) => iso(resolveLocalTime(date, time, zone).instant);

/** @param {{url: string, token: (userId: string) => string, sql: (s: string) => string}} server */
export function createClientFor(server) {
  const passes = [];
  const ok = (label, condition, got) => {
    if (!condition) throw new Error(`FAIL ${label}: ${JSON.stringify(got)}`);
    passes.push(`PASS ${label}`);
  };
  /** `who` null = signed out. */
  const call = async (who, method, path, body) => {
    const res = await fetch(server.url + path, {
      method,
      headers: {
        ...(who ? { Authorization: `Bearer ${server.token(who)}` } : {}),
        'content-type': 'application/json',
        Prefer: 'return=representation',
      },
      body: body && JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  };
  const rpc = (who, name, body) => call(who, 'POST', `/rpc/${name}`, body);

  const addUser = (homeTimezone = 'UTC') => {
    const id = randomUUID();
    server.sql(`insert into auth.users (id) values ('${id}');
      insert into public.profiles (id, home_timezone) values ('${id}', '${homeTimezone}')
        on conflict (id) do update set home_timezone = excluded.home_timezone;`);
    return id;
  };
  /** One value from the database itself, past all rights. */
  const value = (query) => server.sql(query).trim();
  /** The error text of something that must fail, even for the database owner. */
  const errorOf = (query) => {
    try {
      server.sql(query);
      return '';
    } catch (e) {
      return String(e.stdout || e.message);
    }
  };

  /** One change of a medication or schedule, as the app sends it. */
  const step = (who, entity, action, version, record, { at = null, zone = 'UTC', earlier } = {}) =>
    rpc(who, 'sync_plan_step', {
      p_entity: entity,
      p_do: action,
      p_expected_version: version,
      p_record: record,
      p_changed_at: at,
      p_zone: zone,
      ...(earlier ? { p_earlier: earlier } : {}),
    });
  const send = (who, ...doses) => rpc(who, 'sync_doses', { p_doses: doses });
  const page = async (who, after = 0, limit = 500) =>
    (await rpc(who, 'pull_dose_changes', { p_after: after, p_limit: limit })).data;
  /** Every page from a position on. */
  const pullAll = async (who, after = 0, limit = 500) => {
    const items = [];
    let last;
    do {
      last = await page(who, last?.next ?? after, limit);
      items.push(...last.items);
    } while (last.more);
    return { items, next: last.next, last };
  };
  return { passes, ok, call, rpc, addUser, value, errorOf, step, send, page, pullAll };
}

const answer = (status, takenAt, at, extra) => ({
  id: randomUUID(),
  status,
  taken_at: takenAt,
  answered_at: at,
  note: null,
  ...extra,
});
export const taken = (at = '2026-01-10T02:33:00.000Z', extra = {}) => answer('taken', at, at, extra);
export const skipped = (at = '2026-01-10T02:40:00.000Z', extra = {}) => answer('skipped', null, at, extra);

/** A dose planned for 10 January 2026, 08:00 in Kolkata, answered a few minutes later. */
export function doseOf(medicationId, extra = {}) {
  const d = {
    medication_id: medicationId,
    schedule_slot_id: randomUUID(),
    scheduled_local_date: '2026-01-10',
    scheduled_local_time: '08:00',
    timezone: 'Asia/Kolkata',
    medication_name: 'Testalin',
    dosage_amount: 500,
    dosage_unit: 'mg',
    form: 'tablet',
    slot_label: null,
    ...extra,
  };
  return {
    occurrence_id: scheduledOccurrenceId({
      medicationId: d.medication_id,
      scheduleSlotId: d.schedule_slot_id,
      scheduledLocalDate: d.scheduled_local_date,
      scheduledLocalTime: d.scheduled_local_time,
    }),
    scheduled_at: momentOf(d.scheduled_local_date, d.scheduled_local_time, d.timezone),
    expected_version: null,
    answers: [taken()],
    ...d,
  };
}
