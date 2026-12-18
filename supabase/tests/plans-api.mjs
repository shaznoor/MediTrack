/**
 * The history of plans: that every change is in it, dated right, whichever way
 * it was made. Run by run-local.mjs against its disposable database. Fictional
 * data only. Design: docs/PHASE_7_DESIGN.md §2.1 and §3.
 */
import { randomUUID } from 'node:crypto';

import { createClientFor, iso } from './api-helpers.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Filled before the migration runs, to see that plans which already exist get a starting point. */
export function seedBeforePlanHistory(server) {
  const user = randomUUID();
  server.sql(`
    insert into auth.users (id) values ('${user}');
    insert into public.profiles (id, home_timezone) values ('${user}', 'Asia/Kolkata')
      on conflict (id) do update set home_timezone = excluded.home_timezone;
    insert into public.medications (id, user_id, name, is_active) values
      ('${user.replace(/^.{8}/, 'aaaaaaaa')}', '${user}', 'Oldalin', true), ('${user.replace(/^.{8}/, 'bbbbbbbb')}', '${user}', 'Archivol', false);
    begin;
    insert into public.medication_schedules (id, user_id, medication_id, frequency_type, timezone_mode, timezone, start_date)
      values ('${user.replace(/^.{8}/, 'cccccccc')}', '${user}', '${user.replace(/^.{8}/, 'aaaaaaaa')}', 'daily', 'home', 'Asia/Kolkata', '2026-01-01');
    update public.medication_schedules set version = version + 1 where user_id = '${user}';
    insert into public.schedule_slots (id, user_id, schedule_id, local_time)
      values ('${user.replace(/^.{8}/, 'dddddddd')}', '${user}', '${user.replace(/^.{8}/, 'cccccccc')}', '08:00');
    commit;`);
  return user;
}

export async function runPlanApiTests(server, seeded) {
  const { passes, ok, call, rpc, addUser, value, errorOf, step, pullAll } = createClientFor(server);
  const A = addUser('Asia/Kolkata');
  const B = addUser();
  const now = Date.now();
  const back = (days, hours = 0) => iso(now - days * DAY + hours * HOUR);
  const same = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) < 1;

  /** The plans of one record, in the order phones use them. */
  const plansOf = async (who, id) =>
    (await pullAll(who)).items
      .filter((x) => x.kind === 'plan' && x.item.entity_id === id)
      .map((x) => x.item)
      .sort((a, b) => a.version - b.version || (a.part === 0) - (b.part === 0) || a.part - b.part);
  const slots = (...times) => times.map((t, i) => ({ id: slotIds[i], local_time: t, label: null }));
  const schedule = (id, medicationId, times, extra = {}) => ({
    id, medication_id: medicationId, frequency_type: 'daily', interval_days: null, days_of_week: null,
    timezone_mode: 'device', timezone: 'UTC', start_date: '2026-01-01', end_date: null, is_active: true,
    slots: slots(...times), ...extra,
  });
  const content = (times, extra = {}) => ({
    frequency_type: 'daily', interval_days: null, days_of_week: null, timezone_mode: 'device',
    start_date: '2026-01-01', end_date: null, is_active: true, deleted: false,
    slots: times.map((time, i) => ({ id: slotIds[i], time, label: null })), ...extra,
  });
  const times = (p) => p.content.slots.map((s) => s.time).join('+');
  let slotIds = [randomUUID(), randomUUID()];
  const fresh = async (who = A, at = back(20)) => {
    slotIds = [randomUUID(), randomUUID()];
    const m = randomUUID();
    const s = randomUUID();
    await step(who, 'medication', 'save', null, { id: m, name: 'Testalin', dosage_amount: 5, dosage_unit: 'mg' }, { at });
    const r = await step(who, 'schedule', 'save', null, schedule(s, m, ['08:00']), { at, zone: 'Europe/London' });
    if (r.status !== 200) throw new Error(JSON.stringify(r));
    return { m, s };
  };

  // ---- Plans from before the migration ---------------------------------------------------
  const old = (await pullAll(seeded)).items.map((x) => x.item);
  ok('plans that existed already have a starting point', old.length === 3 && old.every((p) => p.zone === 'Asia/Kolkata' && p.part === 0), old);
  ok('archived ones included, with their real version and times',
    old.some((p) => p.content.name === 'Archivol' && p.content.is_active === false) &&
      old.some((p) => p.entity === 'schedule' && p.version === 2 && p.content.slots[0].time === '08:00'), old);
  ok('numbered without gaps', old.map((p) => p.change_no).join() === '1,2,3' && (await pullAll(seeded)).last.last === 3, old);

  // ---- Every kind of change ------------------------------------------------------------------
  let { m, s } = await fresh();
  let plans = await plansOf(A, s);
  ok('a new schedule starts its history when the user made it', plans.length === 1 && same(plans[0].valid_from, back(20)) && plans[0].zone === 'Europe/London', plans);
  ok('complete', JSON.stringify(Object.keys(plans[0].content).sort()) === JSON.stringify(Object.keys(content([])).sort()) && times(plans[0]) === '08:00', plans);

  await step(A, 'schedule', 'save', 1, schedule(s, m, ['09:00', '20:00']), { at: back(15) });
  await step(A, 'schedule', 'save', 2, schedule(s, m, ['09:00', '20:00'], { is_active: false }), { at: back(14) });
  await step(A, 'schedule', 'save', 3, schedule(s, m, ['09:00'], { frequency_type: 'weekly', days_of_week: [1, 5] }), { at: back(13) });
  plans = await plansOf(A, s);
  ok('moved, paused, and changed to weekdays: each is a plan with its own time',
    plans.map((p) => `${times(p)}/${p.content.frequency_type}/${p.content.is_active}`).join() ===
      '08:00/daily/true,09:00+20:00/daily/true,09:00+20:00/daily/false,09:00/weekly/true' &&
      [20, 15, 14, 13].every((d, i) => same(plans[i].valid_from, back(d))), plans);

  for (const [i, change] of [{ name: 'Testalin Forte' }, { dosage_amount: 10 }, { form: 'tablet' }, { end_date: '2027-01-01' }].entries()) {
    await step(A, 'medication', 'save', i + 1, { id: m, name: 'Testalin', dosage_amount: 5, dosage_unit: 'mg', is_active: true, ...change }, { at: back(12 - i) });
  }
  plans = await plansOf(A, m);
  ok('name, strength, form and dates of a medication too', plans.length === 5 && plans[1].content.name === 'Testalin Forte' && plans[4].content.end_date === '2027-01-01', plans);
  await step(A, 'medication', 'save', 5, { id: m, name: 'Testalin', dosage_amount: 5, dosage_unit: 'mg', is_active: true, end_date: '2027-01-01', notes: 'private', instructions: 'private' });
  ok('notes and instructions add nothing', (await plansOf(A, m)).length === 5);
  ok('and never get into the history', !value(`select string_agg(content::text, '') from plan_revisions where user_id = '${A}'`).includes('private'));

  await step(A, 'medication', 'archive', 6, { id: m }, { at: back(5) });
  let [medPlan, planned] = [(await plansOf(A, m)).at(-1), (await plansOf(A, s)).at(-1)];
  ok('archiving also pauses the schedule, at the same moment', !medPlan.content.is_active && !planned.content.is_active && same(medPlan.valid_from, back(5)) && same(planned.valid_from, back(5)), planned);
  await step(A, 'medication', 'save', 7, { id: m, name: 'Testalin', dosage_amount: 5, dosage_unit: 'mg', is_active: true, end_date: '2027-01-01' }, { at: back(4) });
  ok('restoring doesn’t resume it', (await plansOf(A, m)).at(-1).content.is_active && !(await plansOf(A, s)).at(-1).content.is_active);
  await step(A, 'medication', 'delete', 8, { id: m }, { at: back(3) });
  [medPlan, planned] = [(await plansOf(A, m)).at(-1), (await plansOf(A, s)).at(-1)];
  ok('deleting ends both', medPlan.content.deleted && planned.content.deleted && same(planned.valid_from, back(3)), planned);

  ({ m, s } = await fresh());
  await step(A, 'schedule', 'delete', 1, { id: s }, { at: back(2) });
  const second = randomUUID();
  slotIds = [randomUUID(), randomUUID()];
  await step(A, 'schedule', 'save', null, schedule(second, m, ['08:00']), { at: back(1) });
  ok('a deleted schedule ends, and the next one has its own history', (await plansOf(A, s)).at(-1).content.deleted && (await plansOf(A, second)).length === 1);

  // ---- Several changes offline, sent as one -----------------------------------------------------
  ({ m, s } = await fresh());
  const earlier = [
    { at: back(16), zone: 'UTC', content: content(['09:00']) },
    { at: back(12), zone: 'Asia/Kolkata', content: content(['09:00'], { is_active: false }) },
  ];
  const final = { at: back(8), zone: 'UTC', earlier };
  let r = await step(A, 'schedule', 'save', 1, schedule(s, m, ['10:00']), final);
  plans = await plansOf(A, s);
  ok('the plans between come first, under the version that was sent',
    r.data?.version === 2 && plans.map((p) => `${p.version}.${p.part} ${times(p)} ${p.content.is_active}`).join() === '1.0 08:00 true,2.1 09:00 true,2.2 09:00 false,2.0 10:00 true', plans);
  ok('each with its own time and zone', [20, 16, 12, 8].every((d, i) => same(plans[i].valid_from, back(d))) && plans[2].zone === 'Asia/Kolkata', plans);
  r = await step(A, 'schedule', 'save', 1, schedule(s, m, ['10:00']), final);
  ok('sent again after a lost answer: refused by its version, nothing added', r.status === 409 && (await plansOf(A, s)).length === 4, r);

  // ---- What isn't accepted --------------------------------------------------------------------
  const version = async () => value(`select version from medication_schedules where id = '${s}'`);
  const bad = async (label, item) => {
    const res = await step(A, 'schedule', 'save', 2, schedule(s, m, ['11:00']), { at: back(1), earlier: [item] });
    ok(`${label}: refused, and the change with it`, res.status === 400 && (await version()) === '2' && (await plansOf(A, s)).length === 4, res);
  };
  await bad('a plan without its parts', { at: back(2), zone: 'UTC', content: {} });
  await bad('an impossible date', { at: back(2), zone: 'UTC', content: content(['09:00'], { start_date: '2026-02-31' }) });
  await bad('an end before the start', { at: back(2), zone: 'UTC', content: content(['09:00'], { end_date: '2025-01-01' }) });
  await bad('an impossible time', { at: back(2), zone: 'UTC', content: content(['24:00']) });
  await bad('the same time twice', { at: back(2), zone: 'UTC', content: content(['09:00', '09:00']) });
  await bad('an eighth weekday', { at: back(2), zone: 'UTC', content: content(['09:00'], { frequency_type: 'weekly', days_of_week: [7] }) });
  await bad('every 0 days', { at: back(2), zone: 'UTC', content: content(['09:00'], { frequency_type: 'interval_days', interval_days: 0 }) });
  await bad('an unknown pattern', { at: back(2), zone: 'UTC', content: content(['09:00'], { frequency_type: 'hourly' }) });
  await bad('more than 20,000 characters', { at: back(2), zone: 'UTC', content: content(['09:00'], { extra: 'x'.repeat(20001) }) });
  await bad('a time that isn’t one', { at: 'soon', zone: 'UTC', content: content(['09:00']) });
  r = await step(A, 'schedule', 'save', 2, schedule(s, m, ['11:00']), { earlier: Array.from({ length: 101 }, () => earlier[0]) });
  ok('more than 100 plans at once are refused', r.status === 400 && (await version()) === '2', r);
  r = await step(A, 'medication', 'rename', 1, { id: m, name: 'X' });
  ok('an unknown step is refused', r.status === 400, r);

  // ---- Claimed times -----------------------------------------------------------------------------
  r = await step(A, 'schedule', 'save', 2, schedule(s, m, ['11:00']), { at: back(18), earlier: [{ at: back(19), zone: 'Mars+3', content: content(['10:30']) }] });
  plans = (await plansOf(A, s)).slice(-2);
  ok('no plan begins before the one it replaces', r.status === 200 && plans.every((p) => same(p.valid_from, back(8))), plans);
  ok('an unknown zone is replaced, not stored', plans[0].zone === 'UTC', plans);
  await step(A, 'schedule', 'save', 3, schedule(s, m, ['12:00']), { at: iso(now + 5 * DAY) });
  let last = (await plansOf(A, s)).at(-1);
  ok('none begins in the future', Math.abs(Date.parse(last.valid_from) - Date.now()) < 10_000, last);

  // ---- Apps without Phase 7 -------------------------------------------------------------------------
  ({ m, s } = await fresh(A, back(20)));
  r = await call(A, 'PATCH', `/medications?id=eq.${m}`, { name: 'From an old app', version: 2 });
  last = (await plansOf(A, m)).at(-1);
  ok('a change by an app without Phase 7 is in the history, from when it arrived', r.status === 200 && last.content.name === 'From an old app' && Math.abs(Date.parse(last.valid_from) - Date.now()) < 10_000, last);
  ok('read on the home clock', last.zone === 'Asia/Kolkata', last);
  await new Promise((done) => setTimeout(done, 1500));
  const effective = iso(Date.now() - 700); // After the schedule was made, before this request.
  r = await rpc(A, 'sync_medication_schedule', {
    p_id: s, p_medication_id: m, p_expected_version: 1, p_frequency_type: 'daily', p_interval_days: null, p_days_of_week: null,
    p_timezone_mode: 'device', p_timezone: 'UTC', p_start_date: '2026-01-02', p_end_date: null, p_is_active: true,
    p_effective_from: effective, p_slots: slots('08:00'),
  });
  last = (await plansOf(A, s)).at(-1);
  ok('its schedule changes keep the time Phase 6 sends', r.status === 200 && last.version === 2 && same(last.valid_from, effective), last);
  r = await call(A, 'PATCH', `/medications?id=eq.${m}`, { is_active: false, version: 3 });
  ok('its archiving reaches both histories', r.status === 200 && !(await plansOf(A, m)).at(-1).content.is_active && !(await plansOf(A, s)).at(-1).content.is_active);

  // ---- Rights ---------------------------------------------------------------------------------------
  ({ m, s } = await fresh());
  for (const [what, method, path, body] of [
    ['insert a plan', 'POST', '/plan_revisions', { version: 1 }],
    ['change one', 'PATCH', `/plan_revisions?entity_id=eq.${s}`, { valid_from: back(30) }],
    ['delete one', 'DELETE', `/plan_revisions?entity_id=eq.${s}`],
  ]) {
    const refused = await call(A, method, path, body);
    ok(`clients can't ${what}`, refused.status === 403, refused);
  }
  ok('not even the database owner changes one', errorOf(`update plan_revisions set zone = 'UTC' where entity_id = '${s}'`).includes('never changed'));
  ok('another account sees none', (await pullAll(B)).items.length === 0);
  for (const [entity, action, record] of [['medication', 'save', { id: m, name: 'X', is_active: true }], ['medication', 'archive', { id: m }], ['medication', 'delete', { id: m }], ['schedule', 'delete', { id: s }]]) {
    const refused = await step(B, entity, action, 1, record, { earlier: [{ at: back(1), zone: 'UTC', content: content(['09:00']) }] });
    ok(`another account can't ${action} a ${entity}`, refused.status === 409, refused);
  }
  ok('nothing of it changed', value(`select count(*) from plan_revisions where entity_id in ('${m}', '${s}')`) === '2');
  ok('signed out: refused', [401, 403].includes((await step(null, 'medication', 'archive', 1, { id: m })).status));

  // ---- Two devices at once -----------------------------------------------------------------------------
  for (let i = 1; i <= 10; i++) {
    const both = await Promise.all(['09', '10'].map((h) => step(A, 'schedule', 'save', i, schedule(s, m, [`${h}:${10 + i}`]))));
    if (both.map((b) => b.status).sort().join() !== '200,409') throw new Error(`FAIL race ${i}: ${both.map((b) => b.status)}`);
  }
  plans = await plansOf(A, s);
  ok('two devices change a schedule at the same moment, 10 times: one wins, the history has no gap', plans.map((p) => p.version).join() === '1,2,3,4,5,6,7,8,9,10,11', plans.map((p) => p.version));
  ok('the newest plan is always the stored schedule',
    value(`select count(*) from medication_schedules s where private.schedule_plan(s) is distinct from (select r.content from plan_revisions r
      where r.user_id = s.user_id and r.entity = 'schedule' and r.entity_id = s.id order by r.version desc, (r.part = 0) desc limit 1)`) === '0');
  ok('and the stored medication',
    value(`select count(*) from medications m where private.medication_plan(m) is distinct from (select r.content from plan_revisions r
      where r.user_id = m.user_id and r.entity = 'medication' and r.entity_id = m.id order by r.version desc, (r.part = 0) desc limit 1)`) === '0');
  ok('no plan begins before the one it follows',
    value(`select count(*) from (select valid_from, lag(valid_from) over (partition by user_id, entity, entity_id order by version, (part = 0), part) as before from plan_revisions) q where valid_from < before`) === '0');
  return passes;
}
