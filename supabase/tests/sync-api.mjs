/**
 * The sync functions and rules, called over HTTP as the app will call them:
 * through PostgREST, with signed tokens. Run by run-local.mjs against its
 * disposable database. Fictional data only.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const { createClient } = createRequire(new URL('../../apps/mobile/package.json', import.meta.url))(
  '@supabase/supabase-js',
);

const HOUR = 3_600_000;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const iso = (offset) => new Date(Date.now() + offset).toISOString();
const near = (a, b, ms = 3000) => Math.abs(Date.parse(a) - Date.parse(b)) <= ms;
const slot = (id, time, from) => ({
  id,
  local_time: time,
  label: null,
  ...(from ? { effective_from: from } : {}),
});

/**
 * @param {{url: string, secret: string, sql: (s: string) => string, sqlAsync: (s: string) => Promise<void>}} env
 * @returns {Promise<string[]>} the checks that passed; throws at the first that doesn't
 */
export async function runSyncApiTests({ url, secret, sql, sqlAsync }) {
  const passes = [];
  const ok = (label, condition, got) => {
    if (!condition) throw new Error(`FAIL ${label}: ${JSON.stringify(got)}`);
    passes.push(`PASS ${label}`);
  };
  const jwt = (sub) => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, role: 'authenticated', exp })}`;
    return `${head}.${createHmac('sha256', secret).update(head).digest('base64url')}`;
  };
  /** `who` null = signed out. */
  const call = async (who, method, path, body) => {
    const res = await fetch(url + path, {
      method,
      headers: {
        ...(who ? { Authorization: `Bearer ${jwt(who)}` } : {}),
        'content-type': 'application/json',
        Prefer: 'return=representation',
      },
      body: body && JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  };
  const rpc = (who, name, body) => call(who, 'POST', `/rpc/${name}`, body);
  const pull = (who, since) => rpc(who, 'pull_changes', since ? { p_since: since } : {});
  const save = (who, id, medication, version, slots, extra = {}) =>
    rpc(who, 'sync_medication_schedule', {
      p_id: id,
      p_medication_id: medication,
      p_expected_version: version,
      p_frequency_type: 'daily',
      p_interval_days: null,
      p_days_of_week: null,
      p_timezone_mode: 'home',
      p_timezone: 'UTC',
      p_start_date: '2026-01-01',
      p_end_date: null,
      p_is_active: true,
      p_effective_from: null,
      p_slots: slots,
      ...extra,
    });
  const add = (who, id, name) => call(who, 'POST', '/medications', { id, name });
  const patch = (who, id, version, body) =>
    call(who, 'PATCH', `/medications?id=eq.${id}&version=eq.${version}`, body);
  const find = (r, id) => r.data.slots.find((s) => s.id === id);

  const A = randomUUID();
  const B = randomUUID();
  sql(`insert into auth.users (id, is_anonymous) values ('${A}', false), ('${B}', true);`);
  let r;

  // ---- Medication versions and deletion (A2) ----------------------------------
  const med = randomUUID();
  await add(A, med, 'Testalin');
  r = await call(A, 'PATCH', `/medications?id=eq.${med}`, { notes: 'x' });
  ok('medication update without a version is refused', r.status === 409 && r.data.code === 'PT409', r);
  r = await patch(A, med, 1, { version: 5 });
  ok('medication version skipped ahead is refused', r.status === 409, r);
  r = await patch(A, med, 1, { version: 2, notes: 'ok', is_active: true });
  ok('medication update at the expected version', r.status === 200 && r.data[0].version === 2, r);
  r = await patch(A, med, 1, { version: 2, notes: 'stale' });
  ok('stale medication update changes nothing', r.data.length === 0, r);

  // ---- Schedules are complete and single (B3, B4) ------------------------------
  const sch = randomUUID();
  const s1 = randomUUID();
  const s2 = randomUUID();
  r = await save(A, sch, med, null, []);
  ok('schedule without times is refused', r.status === 400 && r.data.code === '23514', r);
  r = await save(A, sch, med, null, [slot(s1, '08:00'), slot(s1, '09:00')]);
  ok('repeated slot id is refused', r.status === 400 && r.data.code === '23514', r);
  r = await save(A, sch, med, null, [slot(null, '08:00')]);
  ok('slot without an id is refused', r.status === 400 && r.data.code === '23514', r);
  const direct = {
    medication_id: med,
    frequency_type: 'daily',
    timezone_mode: 'home',
    timezone: 'UTC',
    start_date: '2026-01-01',
  };
  r = await call(A, 'POST', '/medication_schedules', direct);
  ok('direct insert without times is refused at commit', r.status === 400 && r.data.code === '23514', r);

  // ---- When a change counts from ------------------------------------------------
  const tenHoursAgo = iso(-10 * HOUR);
  const both = [slot(s1, '08:00', tenHoursAgo), slot(s2, '09:00', tenHoursAgo)];
  r = await save(A, sch, med, null, both, { p_effective_from: tenHoursAgo });
  ok(
    'offline create counts from when it was made',
    r.status === 200 &&
      r.data.version === 1 &&
      near(r.data.effective_from, tenHoursAgo, 1) &&
      r.data.slots.every((s) => near(s.effective_from, tenHoursAgo, 1)),
    r,
  );
  r = await save(A, sch, med, null, [slot(s1, '08:00')]);
  ok('repeated create is refused, not duplicated', r.status === 409, r);
  r = await save(A, randomUUID(), med, null, [slot(randomUUID(), '08:00')]);
  ok('second schedule is refused', r.status === 409, r);
  r = await save(A, sch, med, 1, [slot(s1, '09:00'), slot(s2, '08:00')]);
  ok(
    'two times swapped in one save',
    r.status === 200 &&
      r.data.version === 2 &&
      r.data.slots.length === 2 &&
      find(r, s1).local_time === '09:00:00' &&
      find(r, s2).local_time === '08:00:00',
    r,
  );
  ok('without a claimed time, changed slots count from now', r.data.slots.every((s) => near(s.effective_from, iso(0))), r);
  ok('a slot edit leaves the schedule’s own date', near(r.data.effective_from, tenHoursAgo, 1), r);
  const lastChange = r.data.updated_at;
  r = await save(A, sch, med, 2, [slot(s1, '10:00', iso(-20 * HOUR)), slot(s2, '08:00')]);
  ok(
    'a claim before the last server change moves up to it',
    r.status === 200 && Date.parse(find(r, s1).effective_from) === Date.parse(lastChange),
    r,
  );
  r = await save(A, sch, med, 3, [slot(s1, '10:30', iso(5 * HOUR)), slot(s2, '08:00')]);
  ok('a claim in the future becomes now', near(find(r, s1).effective_from, iso(0)), r);
  const current = [slot(s1, '10:30'), slot(s2, '08:00')];
  r = await save(A, sch, med, 4, current, { p_is_active: false, p_timezone_mode: 'device' });
  ok('edit and pause in one step', r.status === 200 && r.data.version === 5 && !r.data.is_active, r);
  r = await save(A, sch, med, 4, [slot(s1, '11:30')]);
  ok('stale schedule save is refused', r.status === 409 && r.data.code === 'PT409', r);
  r = await save(A, sch, med, 5, current, { p_timezone_mode: 'device' });
  ok('resume', r.status === 200 && r.data.version === 6 && r.data.is_active, r);
  r = await call(A, 'PATCH', `/medication_schedules?id=eq.${sch}&version=eq.6`, {
    version: 7,
    effective_from: tenHoursAgo,
  });
  ok('the effective date is still not directly writable', r.data.code === '42501', r);
  r = await rpc(A, 'set_config', {
    setting_name: 'meditrack.effective_from',
    new_value: '{}',
    is_local: false,
  });
  ok('the setting behind it can’t be reached through the API', r.status === 404, r);

  // ---- Apps installed before sync ----------------------------------------------
  r = await rpc(A, 'save_medication_schedule', {
    p_id: sch,
    p_medication_id: med,
    p_expected_version: 6,
    p_frequency_type: 'daily',
    p_interval_days: null,
    p_days_of_week: null,
    p_timezone_mode: 'device',
    p_timezone: 'UTC',
    p_start_date: '2026-01-02',
    p_end_date: null,
    p_slots: current,
  });
  ok('the earlier save still works, counted from now', r.status === 200 && r.data.version === 7 && near(r.data.effective_from, iso(0)), r);

  // ---- Archive -------------------------------------------------------------------
  const archived = (await patch(A, med, 2, { version: 3, is_active: false })).data[0];
  r = await call(A, 'GET', `/medication_schedules?id=eq.${sch}`);
  ok(
    'archiving pauses the schedule: one version up, same updated_at as the medication',
    r.data[0].version === 8 && !r.data[0].is_active && r.data[0].updated_at === archived.updated_at,
    [r, archived],
  );
  r = await save(A, sch, med, 8, [slot(s1, '10:30')]);
  ok('resume under an archived medication is refused', r.status === 400 && r.data.code === '23514', r);
  const med2 = randomUUID();
  const sch2 = randomUUID();
  await add(A, med2, 'Placebex');
  r = await save(A, sch2, med2, null, [slot(randomUUID(), '08:00')], {
    p_is_active: false,
    p_effective_from: iso(-200 * 24 * HOUR),
  });
  ok(
    'create paused; a claim 200 days old becomes 90',
    r.status === 200 && !r.data.is_active && near(r.data.effective_from, iso(-90 * 24 * HOUR)),
    r,
  );

  // ---- Pull ------------------------------------------------------------------------
  r = await pull(A);
  ok(
    'full pull returns everything of the caller',
    r.status === 200 &&
      r.data.user_id === A &&
      r.data.full &&
      r.data.profile.id === A &&
      r.data.medications.length === 2 &&
      r.data.schedules.length === 2 &&
      r.data.schedules.every((s) => s.slots.length > 0),
    r,
  );
  sql(`alter table public.medications disable trigger user;
       update public.medications set updated_at = now() - interval '1 day' where user_id = '${A}';
       alter table public.medications enable trigger user;`);
  const cursor = r.data.server_time;
  r = await pull(A, cursor);
  ok('incremental pull leaves out what is older', !r.data.full && r.data.medications.length === 0, r);
  r = await patch(A, med2, 1, { version: 2, deleted_at: '2001-01-01T00:00:00Z' });
  ok('the deletion time is the server’s', near(r.data[0].deleted_at, iso(0)), r);
  r = await pull(A, cursor);
  ok(
    'a deletion arrives with its schedule and slots',
    r.data.medications.length === 1 &&
      r.data.medications[0].deleted_at &&
      r.data.schedules.find((s) => s.id === sch2).deleted_at &&
      r.data.schedules.find((s) => s.id === sch2).slots.every((s) => s.deleted_at),
    r,
  );
  r = await save(A, randomUUID(), med2, null, [slot(randomUUID(), '08:00')], { p_is_active: false });
  ok('a deleted medication takes no schedule, not even a paused one', r.status === 400 && r.data.code === '23514', r);
  r = await patch(A, med2, 2, { version: 3, deleted_at: null });
  ok('deletion is final', r.status === 409, r);

  // Stamped before a pull, committed after it.
  const slow = sqlAsync(`begin;
    update public.medications set notes = 'slow', version = version + 1 where id = '${med}';
    select pg_sleep(3);
    commit;`);
  await new Promise((done) => setTimeout(done, 1200));
  r = await pull(A, cursor);
  const unseen = !r.data.medications.some((m) => m.id === med);
  const next = r.data.server_time;
  await slow;
  r = await pull(A, next);
  const late = r.data.medications.find((m) => m.id === med);
  ok('a slow change missed by one pull is caught by the next', unseen && late?.notes === 'slow' && late.updated_at < next, { unseen, late, next });

  // ---- Other accounts --------------------------------------------------------------
  r = await pull(B);
  ok('another account pulls only its own', r.data.user_id === B && r.data.medications.length === 0 && r.data.schedules.length === 0, r);
  r = await save(B, sch, med, 8, [slot(s1, '01:00')]);
  ok('another account can’t save over it', r.status === 409, r);
  r = await save(B, randomUUID(), med, null, [slot(randomUUID(), '01:00')]);
  ok('another account can’t add to its medication', r.status >= 400, r);
  r = await pull(null);
  ok('signed out can’t pull', r.status === 401, r);
  r = await save(null, sch, med, 8, [slot(s1, '01:00')]);
  ok('signed out can’t save', r.status === 401, r);
  const client = createClient(url, 'k', {
    global: {
      headers: { Authorization: `Bearer ${jwt(A)}` },
      fetch: (u, init) => fetch(String(u).replace('/rest/v1', ''), init),
    },
    accessToken: async () => jwt(B),
  });
  r = await client.rpc('pull_changes');
  ok('a request keeps its own token after an account switch', r.data?.user_id === A, r);

  // ---- Simultaneous saves, and size --------------------------------------------------
  const med3 = randomUUID();
  const sch3 = randomUUID();
  const s3 = randomUUID();
  await add(A, med3, 'Racetol');
  await save(A, sch3, med3, null, [slot(s3, '08:00')]);
  const race = await Promise.all(
    ['08:10', '08:20', '08:30', '08:40'].map((t) => save(A, sch3, med3, 1, [slot(s3, t)])),
  );
  const statuses = race.map((x) => x.status).sort();
  ok('of four simultaneous saves one wins', statuses.join() === '200,409,409,409', statuses);
  sql(`insert into public.medications (user_id, name) select '${B}', 'Fictional ' || i from generate_series(1, 1200) i;`);
  r = await pull(B);
  ok('the API’s 1,000-row limit doesn’t shorten a pull', r.data.medications.length === 1200, r.data.medications.length);

  return passes;
}
