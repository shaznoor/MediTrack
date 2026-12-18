/**
 * Dose records: what the server accepts, the history it writes, conflicts, two
 * devices at once and downloading. Run by run-local.mjs against its disposable
 * database. Fictional data only. Design: docs/PHASE_7_DESIGN.md §3 to §5.
 */
import { randomUUID } from 'node:crypto';

import { createClientFor, doseOf, iso, momentOf, skipped, taken } from './api-helpers.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const first = (r) => r.data?.[0] ?? {};

export async function runDoseApiTests(server) {
  const { passes, ok, call, rpc, addUser, value, errorOf, step, send, page, pullAll } = createClientFor(server);
  const A = addUser();
  const B = addUser();
  const addMedication = async (who, name = 'Testalin') =>
    (await step(who, 'medication', 'save', null, { id: randomUUID(), name })).data.id;
  const med = await addMedication(A);
  const otherMed = await addMedication(A, 'Placebex');
  const refusedAs = async (label, why, dose, who = A) => {
    const r = first(await send(who, dose));
    ok(label, r.result === 'refused' && r.why === why, r);
  };
  const saved = async (label, dose) => {
    const r = first(await send(A, dose));
    ok(label, r.result === 'saved', r);
    return r.dose;
  };

  // ---- What can be recorded ----------------------------------------------------
  const plain = await saved('an answer is saved', doseOf(med));
  ok('as version 1, with its history', plain.version === 1 && plain.history.length === 1 && plain.history[0].reason === 'answer' && plain.history[0].from_status === null, plain);
  ok('the owner comes from the session', plain.user_id === A, plain);
  for (const status of ['missed', 'due', 'snoozed', 'TAKEN', null]) {
    await refusedAs(`status ${status} can't be recorded`, 'invalid', doseOf(med, { answers: [skipped(undefined, { status })] }));
  }
  await refusedAs('a record can’t start as taken back', 'invalid', doseOf(med, { answers: [skipped(undefined, { status: 'pending' })] }));
  await refusedAs('taken needs a time', 'invalid', doseOf(med, { answers: [taken(undefined, { taken_at: null })] }));
  await refusedAs('skipped has none', 'invalid', doseOf(med, { answers: [skipped(undefined, { taken_at: '2026-01-10T03:00:00Z' })] }));
  await refusedAs('an answer needs an id', 'invalid', doseOf(med, { answers: [taken(undefined, { id: null })] }));
  await refusedAs('a dose without answers is refused', 'invalid', doseOf(med, { answers: [] }));
  await refusedAs('a 501-character note is refused', 'invalid', doseOf(med, { answers: [taken(undefined, { note: 'x'.repeat(501) })] }));

  // ---- Times -------------------------------------------------------------------
  const now = Date.now();
  await saved('taken 23 hours before its time is allowed', doseOf(med, { answers: [taken('2026-01-09T03:30:00Z')] }));
  await refusedAs('25 hours before is refused', 'invalid', doseOf(med, { answers: [taken('2026-01-09T01:30:00Z')] }));
  await saved('a phone clock 4 minutes ahead is fine', doseOf(med, { answers: [taken(iso(now + 4 * MINUTE))] }));
  await refusedAs('taken an hour from now is put off, not stored', 'later', doseOf(med, { answers: [taken(iso(now + HOUR))] }));
  await refusedAs('even if it was answered now', 'later', doseOf(med, { answers: [taken(iso(now + HOUR), { answered_at: iso(now) })] }));
  await refusedAs('answered an hour from now too', 'later', doseOf(med, { answers: [skipped(iso(now + HOUR))] }));
  await refusedAs('a dose planned in three days can’t be answered', 'later',
    doseOf(med, { scheduled_local_date: iso(now + 3 * DAY).slice(0, 10), answers: [skipped(iso(now))] }));

  // ---- Identity ----------------------------------------------------------------
  await refusedAs('a made-up occurrence id is refused', 'invalid', doseOf(med, { occurrence_id: randomUUID() }));
  const fits = doseOf(med);
  for (const [field, other] of [
    ['medication_id', otherMed],
    ['schedule_slot_id', randomUUID()],
    ['scheduled_local_date', '2026-01-11'],
    ['scheduled_local_time', '09:00'],
  ]) {
    await refusedAs(`an id that doesn't fit its ${field} is refused`, 'invalid', { ...fits, [field]: other });
  }
  await refusedAs('a moment that doesn’t fit date, time and zone is refused', 'invalid', { ...doseOf(med), scheduled_at: '2026-01-10T08:00:00Z' });
  for (const timezone of ['Mars/Base', 'Mars+3', '', null]) {
    await refusedAs(`timezone "${timezone}" is refused`, 'invalid', { ...doseOf(med), timezone });
  }
  for (const [date, time, timezone] of [
    ['2026-03-08', '02:30', 'America/New_York'],
    ['2026-11-01', '01:30', 'America/New_York'],
    ['2026-03-29', '01:30', 'Europe/London'],
    ['2026-10-04', '02:15', 'Australia/Lord_Howe'],
  ]) {
    await saved(`the app's moment on a clock change fits: ${timezone}, ${date}`,
      doseOf(med, { scheduled_local_date: date, scheduled_local_time: time, timezone, answers: [taken(momentOf(date, time, timezone))] }));
  }
  const slot = randomUUID();
  await step(A, 'schedule', 'save', null, {
    id: randomUUID(), medication_id: med, frequency_type: 'daily', interval_days: null, days_of_week: null,
    timezone_mode: 'device', timezone: 'UTC', start_date: '2026-01-01', end_date: null, is_active: true,
    slots: [{ id: slot, local_time: '08:00', label: null }],
  });
  await refusedAs('a time of another medication is refused', 'invalid', doseOf(otherMed, { schedule_slot_id: slot }));
  await saved('its own is fine', doseOf(med, { schedule_slot_id: slot }));
  await refusedAs('a medication the server doesn’t have yet: try again later', 'no_medication', doseOf(randomUUID()));

  // ---- Corrections and history ---------------------------------------------------
  const line = (h) => `${h.version}:${h.from_status}>${h.to_status}:${h.reason}`;
  const historyRows = (d) => Number(value(`select count(*) from dose_status_history where occurrence_id = '${d.occurrence_id}'`));
  const d = doseOf(med);
  await send(A, d);
  const offline = [
    skipped('2026-01-10T05:00:00Z'),
    taken('2026-01-10T02:50:00Z', { answered_at: '2026-01-10T06:00:00Z' }),
    skipped('2026-01-10T07:00:00Z', { status: 'pending' }),
  ];
  let r = first(await send(A, { ...d, expected_version: 1, answers: offline }));
  ok('three corrections made offline give three versions and three rows, in order',
    r.dose?.history.map(line).join() === '1:null>taken:answer,2:taken>skipped:correction,3:skipped>taken:correction,4:taken>pending:correction', r);
  r = first(await send(A, { ...d, expected_version: 1, answers: offline }));
  ok('the same request again changes nothing', r.result === 'saved' && r.dose.version === 4 && historyRows(d) === 4, r);
  await refusedAs('nothing can be taken back twice', 'invalid', { ...d, expected_version: 4, answers: [skipped(undefined, { status: 'pending' })] });
  await refusedAs('one impossible answer refuses the dose', 'invalid',
    { ...d, expected_version: 4, answers: [taken('2026-01-10T03:00:00Z'), taken('2020-01-01T00:00:00Z')] });
  ok('and undoes the good answer before it, with its history', value(`select version from dose_logs where occurrence_id = '${d.occurrence_id}'`) === '4' && historyRows(d) === 4);
  r = first(await send(A, { ...d, expected_version: 4, medication_name: 'Renamed', dosage_amount: 1, slot_label: 'x', answers: [taken('2026-01-10T03:00:00Z')] }));
  ok('what was planned stays as first recorded', r.dose.version === 5 && r.dose.medication_name === 'Testalin' && Number(r.dose.dosage_amount) === 500 && r.dose.slot_label === null, r);
  await refusedAs('an answer that changes nothing is refused', 'invalid', { ...d, expected_version: 5, answers: [taken('2026-01-10T03:00:00Z')] });
  r = first(await send(A, { ...d, expected_version: 5, answers: [taken('2026-01-10T03:00:00Z', { note: 'with food' })] }));
  ok('a note alone is marked as a note', r.dose.history.at(-1).reason === 'note' && r.dose.note === 'with food', r);
  ok('and its text isn’t copied into the history', !JSON.stringify(r.dose.history).includes('with food'), r);

  const lost = doseOf(med);
  await send(A, lost);
  r = first(await send(A, { ...lost, answers: [lost.answers[0], skipped('2026-01-10T09:00:00Z')] }));
  ok('lost response, then another correction: only the new answer is added', r.result === 'saved' && r.dose.version === 2 && r.dose.history.length === 2, r);

  // ---- Conflicts -----------------------------------------------------------------
  const x = doseOf(med);
  const mine = skipped('2026-01-10T04:00:00Z');
  await send(A, x);
  r = first(await send(A, { ...x, answers: [mine] }));
  ok('another answer for the same dose is a conflict, and the server’s copy comes back', r.result === 'conflict' && r.dose.status === 'taken', r);
  ok('it stores nothing', r.dose.version === 1 && historyRows(x) === 1, r);
  r = first(await send(A, { ...x, expected_version: 1, keep: 'mine', answers: [{ ...mine, id: randomUUID() }] }));
  let row = r.dose?.history.at(-1);
  ok('keep mine: it stands, and the server adds its own answer as not kept',
    r.dose?.status === 'skipped' && row.reason === 'conflict' && row.not_kept.length === 1 && row.not_kept[0].by === 'server' && row.not_kept[0].status === 'taken', r);

  const y = doseOf(med);
  await send(A, y);
  const decision = { ...y, expected_version: 1, keep: 'theirs', answers: [{ ...mine, id: randomUUID() }], not_kept: [mine, { status: 'missed' }, { by: 'server', status: 'taken', taken_at: '2026-01-10T03:00:00Z' }] };
  r = first(await send(A, decision));
  row = r.dose?.history.at(-1);
  ok('keep theirs: the record says the same, one version on', r.dose?.status === 'taken' && r.dose.version === 2 && row.from_status === 'taken' && row.to_status === 'taken', r);
  ok('and this phone’s answers are kept as not kept, never in the server’s name', row.not_kept.length === 2 && row.not_kept.every((n) => n.by === 'device') && row.not_kept[0].status === 'skipped', row);
  r = first(await send(A, decision));
  ok('a repeated decision is stored once', r.result === 'saved' && r.dose.version === 2 && historyRows(y) === 2, r);
  ok('a decision about an old version is asked again', first(await send(A, { ...y, expected_version: 1, keep: 'mine', answers: [skipped()] })).result === 'conflict');
  await refusedAs('keep theirs has to say what was given up', 'invalid', { ...y, expected_version: 2, keep: 'theirs', answers: [skipped()] });
  await refusedAs('a decision dated an hour from now is put off', 'later', { ...y, expected_version: 2, keep: 'theirs', answers: [skipped(iso(now + HOUR))], not_kept: [mine] });
  await refusedAs('there is no third way to decide', 'invalid', { ...y, expected_version: 2, keep: 'both', answers: [skipped()], not_kept: [mine] });

  // ---- No way around --------------------------------------------------------------
  const mineOnly = `occurrence_id=eq.${d.occurrence_id}`;
  for (const [what, method, path, body] of [
    ['insert a dose', 'POST', '/dose_logs', { occurrence_id: randomUUID() }],
    ['update a dose', 'PATCH', `/dose_logs?${mineOnly}`, { status: 'skipped' }],
    ['delete a dose', 'DELETE', `/dose_logs?${mineOnly}`],
    ['insert history', 'POST', '/dose_status_history', { occurrence_id: d.occurrence_id, version: 99 }],
    ['update history', 'PATCH', `/dose_status_history?${mineOnly}`, { to_status: 'skipped' }],
    ['delete history', 'DELETE', `/dose_status_history?${mineOnly}`],
    ['move the change counter', 'PATCH', `/dose_sync_state?user_id=eq.${A}`, { last_change: 0 }],
  ]) {
    const refused = await call(A, method, path, body);
    ok(`clients can't ${what}`, refused.status === 403, refused);
  }
  for (const name of ['save_doses', 'save_dose', 'next_change', 'start_tracking', 'add_earlier_plans', 'dose_json']) {
    ok(`private.${name} can't be called through the API`, (await rpc(A, name, {})).status === 404);
  }
  ok('people have no right on the inner functions either',
    value(`select string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and has_function_privilege('authenticated', p.oid, 'execute')`) === 'add_earlier_plans,dose_json,save_doses,start_tracking');
  ok('signed-out visitors have none at all',
    value(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where has_function_privilege('anon', p.oid, 'execute') and (n.nspname = 'private' or p.proname in ('sync_doses', 'sync_plan_step', 'pull_dose_changes', 'start_dose_tracking'))`) === '0');
  ok('every function that runs with more rights has a fixed search path',
    value(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private') and p.prosecdef and not coalesce(p.proconfig::text like '%search_path=%', false)`) === '0');
  const where = `where occurrence_id = '${d.occurrence_id}'`;
  ok('not even the database owner skips a version', errorOf(`update dose_logs set version = version + 2 ${where}`).includes('exactly 1'));
  ok('or changes what was planned', errorOf(`update dose_logs set version = version + 1, scheduled_at = now() ${where}`).includes('never changes'));
  ok('or stores a missed dose', errorOf(`update dose_logs set version = version + 1, status = 'missed', taken_at = null ${where}`).includes('dose_logs_status_check'));
  ok('or changes history', errorOf(`update dose_status_history set to_status = 'skipped' ${where}`).includes('never changed'));

  // ---- Other accounts --------------------------------------------------------------
  for (const table of ['dose_logs', 'dose_status_history', 'plan_revisions', 'dose_sync_state']) {
    const seen = await call(B, 'GET', `/${table}`);
    ok(`another account sees nothing in ${table}`, seen.status === 200 && seen.data.length === 0, seen);
    ok(`signed out, ${table} is closed`, [401, 403].includes((await call(null, 'GET', `/${table}`)).status));
  }
  ok('another account downloads nothing', (await pullAll(B)).items.length === 0);
  r = first(await send(B, { ...d, expected_version: 6 }));
  ok('another account can’t touch a dose, or learn that it exists', r.result !== 'saved' && r.dose === null, r);
  await refusedAs('another account’s medication is refused', 'no_medication', doseOf(med), B);
  const medB = await addMedication(B);
  r = first(await send(B, doseOf(medB, { user_id: A })));
  ok('a user id in the request is ignored', r.result === 'saved' && r.dose.user_id === B, r);
  for (const [name, body] of [['sync_doses', { p_doses: [d] }], ['pull_dose_changes', {}], ['start_dose_tracking', { p_at: iso(now), p_zone: 'UTC' }]]) {
    ok(`signed out, ${name} is refused`, [401, 403].includes((await rpc(null, name, body)).status));
  }

  // ---- Batches and two devices at once -----------------------------------------------
  const batch = await send(A, doseOf(med), doseOf(med, { occurrence_id: randomUUID() }), { ...d, expected_version: 1, answers: [skipped()] }, doseOf(med));
  ok('in one request every dose is judged by itself', batch.data.map((q) => q.result).join() === 'saved,refused,conflict,saved', batch);
  ok('50 doses fit in a request', (await send(A, ...Array.from({ length: 50 }, () => doseOf(med)))).data.every((q) => q.result === 'saved'));
  ok('51 don’t', (await send(A, ...Array.from({ length: 51 }, () => doseOf(med)))).status === 400);
  ok('nor does nothing', (await send(A)).status === 400);

  const races = async (prepare, left, right, rows) => {
    for (let i = 0; i < 20; i++) {
      const q = doseOf(med);
      if (prepare) await send(A, q);
      const both = await Promise.all([send(A, left(q)), send(A, right(q))]);
      const results = both.map((b) => first(b).result).sort().join();
      if (results !== 'conflict,saved' || historyRows(q) !== rows) return { results, rows: historyRows(q) };
    }
    return null;
  };
  let wrong = await races(false, (q) => q, (q) => ({ ...q, answers: [skipped()] }), 1);
  ok('two devices answer a dose at the same moment, 20 times: always one saved, one conflict', !wrong, wrong);
  wrong = await races(true, (q) => ({ ...q, expected_version: 1, answers: [skipped()] }), (q) => ({ ...q, expected_version: 1, answers: [taken('2026-01-10T04:00:00Z')] }), 2);
  ok('two corrections at the same moment, 20 times: one saved, one conflict, one new row', !wrong, wrong);
  const many = Array.from({ length: 40 }, () => doseOf(med));
  const crossed = await Promise.all([send(A, ...many), send(A, ...[...many].reverse())]);
  ok('the same 40 doses sent twice in opposite order: no deadlock, none twice', crossed.every((q) => q.status === 200 && q.data.every((z) => z.result === 'saved' && z.dose.version === 1)), crossed.map((q) => q.status));
  const mixed = await Promise.all([
    send(A, ...Array.from({ length: 30 }, () => doseOf(med))),
    step(A, 'medication', 'save', 1, { id: med, name: 'Testalin Forte', is_active: true }),
    send(A, ...Array.from({ length: 30 }, () => doseOf(med))),
  ]);
  ok('a medication changes while its doses arrive: all accepted', mixed.every((q) => q.status === 200), mixed.map((q) => q.status));
  const late = doseOf(med);
  await step(A, 'medication', 'delete', 2, { id: med });
  await saved('a dose recorded offline is kept after its medication was deleted', late);
  await saved('and can still be corrected', { ...late, expected_version: 1, answers: [skipped()] });
  ok('for every dose, the history is exactly versions 1 to n',
    value(`select count(*) from dose_logs d
      left join lateral (select max(version) as newest, count(*) as n from dose_status_history h
        where h.user_id = d.user_id and h.occurrence_id = d.occurrence_id) h on true
      where d.version is distinct from h.newest or d.version is distinct from h.n`) === '0');
  ok('and each row starts where the one before it ended',
    value(`select count(*) from (select from_status, from_taken_at, lag(to_status) over w as s, lag(to_taken_at) over w as t from dose_status_history
      window w as (partition by user_id, occurrence_id order by version)) q where (from_status, from_taken_at) is distinct from (s, t)`) === '0');

  // ---- Downloading -----------------------------------------------------------------
  const C = addUser();
  const medC = await addMedication(C);
  const all = [];
  for (let i = 0; i < 10; i++) {
    const group = Array.from({ length: 50 }, () => doseOf(medC));
    all.push(...group);
    await send(C, ...group);
  }
  ok('doses of one request share a time but never a change number',
    value(`select count(distinct change_no) = count(*) and count(distinct updated_at) < count(*) from dose_logs where user_id = '${C}'`) === 't');

  const copy = new Map();
  const store = (items) => {
    for (const { kind, item } of items) {
      if (kind === 'dose' && (copy.get(item.occurrence_id)?.version ?? 0) < item.version) copy.set(item.occurrence_id, item);
    }
  };
  let writing = true;
  let writes = 0;
  const writers = Array.from({ length: 3 }, async () => {
    while (writing) {
      const q = all[Math.floor(Math.random() * all.length)];
      const [cur] = (await call(C, 'GET', `/dose_logs?occurrence_id=eq.${q.occurrence_id}&select=version,status`)).data;
      await send(C, doseOf(medC), { ...q, expected_version: cur.version, answers: [cur.status === 'taken' ? skipped() : taken()] });
      writes += 2;
    }
  });
  let next = 0;
  let more = true;
  for (let pages = 0; more || pages < 50; pages++) {
    const p = await page(C, next, 37);
    if (pages % 5 === 1) continue; // The page never arrived.
    store(p.items);
    if (pages % 5 === 3) continue; // Stored twice: the position wasn't saved.
    ({ next, more } = p);
  }
  writing = false;
  await Promise.all(writers);
  const rest = await pullAll(C, next, 37);
  store(rest.items);
  const got = [...copy.values()].map((q) => `${q.occurrence_id}:${q.version}:${q.status}`).sort().join();
  ok('pages of 37 while three writers change things, some lost, some repeated: the copy is exact', writes > 20 &&
    got === value(`select string_agg(occurrence_id || ':' || version || ':' || status, ',' order by occurrence_id) from dose_logs where user_id = '${C}'`), { writes, copied: copy.size });
  ok('with every history row once', [...copy.values()].every((q) => q.history.map((h) => h.version).join() === Array.from({ length: q.version }, (_, i) => i + 1).join()));
  const empty = await page(C, rest.next);
  ok('nothing new: an empty page that stays where it was', empty.items.length === 0 && !empty.more && empty.next === rest.next, empty);
  ok('a page never holds more than 500', (await page(C, 0, 100000)).items.length === 500);

  const D = addUser();
  const medD = await addMedication(D);
  const position = (await pullAll(D)).next;
  const slow = server.sqlAsync(`begin; select private.next_change('${D}'); select pg_sleep(2); commit;`);
  await wait(900);
  const sending = send(D, doseOf(medD));
  await wait(300);
  const meanwhile = await page(D, position);
  await Promise.all([sending, slow]);
  const after = await pullAll(D, position);
  ok('a later change waits for an earlier one, so no number is seen before a lower one', meanwhile.items.length === 0 && after.items[0].item.change_no === position + 2, after);
  ok('after a restored backup the phone can see that its position is too high', (await page(D, 900)).last < 900);

  // ---- Tracking and account deletion ------------------------------------------------------
  await rpc(A, 'start_dose_tracking', { p_at: iso(now - 5 * DAY), p_zone: 'Asia/Kolkata' });
  await rpc(A, 'start_dose_tracking', { p_at: iso(now - DAY), p_zone: 'UTC' });
  let state = await page(A);
  ok('tracking keeps the earliest start, with its zone', Math.abs(Date.parse(state.tracking_from) - (now - 5 * DAY)) < 1000 && state.tracking_zone === 'Asia/Kolkata', state.tracking_from);
  await rpc(D, 'start_dose_tracking', { p_at: '2020-01-01T00:00:00Z', p_zone: 'UTC' });
  state = await page(D);
  ok('at most 30 days back', Math.abs(Date.parse(state.tracking_from) - (Date.now() - 30 * DAY)) < MINUTE, state.tracking_from);
  ok('an unknown timezone doesn’t start it', (await rpc(B, 'start_dose_tracking', { p_at: iso(now), p_zone: 'Mars/Base' })).status === 400);
  server.sql(`delete from auth.users where id = '${A}'`);
  ok('deleting the account removes all of it',
    value(`select (select count(*) from dose_logs where user_id = '${A}') + (select count(*) from dose_status_history where user_id = '${A}')
      + (select count(*) from plan_revisions where user_id = '${A}') + (select count(*) from dose_sync_state where user_id = '${A}')`) === '0');
  return passes;
}
