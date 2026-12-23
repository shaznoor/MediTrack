/**
 * The delete-account function against the real tables, triggers and rules of
 * the disposable server. Only the Auth server is a stand-in: it answers as
 * documented and removes the user from auth.users. TEST ONLY.
 */
import { createHmac, randomUUID } from 'node:crypto';

import { createHandler } from '../functions/delete-account/handler.ts';
import { createClientFor, doseOf, taken } from './api-helpers.mjs';

const TABLES = [
  'profiles', 'medications', 'medication_schedules', 'schedule_slots',
  'plan_revisions', 'dose_sync_state', 'dose_logs', 'dose_status_history',
];
const SECRET = 'test-only-server-key';

export async function runDeleteAccountTests(server) {
  const t = createClientFor(server);
  const { ok, call, value, addUser, step, send } = t;
  const now = () => Math.floor(Date.now() / 1000);

  // ---- Stand-in Auth server --------------------------------------------------
  const signing = randomUUID();
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const sign = (head) => createHmac('sha256', signing).update(head).digest('base64url');
  const tokenOf = (sub, { amr = [{ method: 'password', timestamp: now() }], exp = now() + 3600, ...rest } = {}) => {
    const head = `${b64({ alg: 'HS256' })}.${b64({ sub, exp, amr, ...rest })}`;
    return `${head}.${sign(head)}`;
  };
  const guestOf = (sub) => tokenOf(sub, { amr: [{ method: 'anonymous', timestamp: now() - 9e6 }], is_anonymous: true });
  let fault = null;
  const requests = [];
  const json = (status, body) => new Response(JSON.stringify(body), { status });
  const authServer = async (url, { method, headers }) => {
    const path = new URL(url).pathname;
    requests.push(`${method} ${path}`);
    const early = await fault?.(method, path);
    if (early) return early;
    const bearer = headers.authorization.slice(7);
    if (headers.apikey !== SECRET) return json(401, {});
    if (method === 'GET' && path === '/auth/v1/user') {
      const [h, p, s] = bearer.split('.');
      const claims = s && s === sign(`${h}.${p}`) ? JSON.parse(Buffer.from(p, 'base64url')) : null;
      if (!claims || claims.exp < now()) return json(403, { error_code: 'bad_jwt' });
      const guest = value(`select is_anonymous from auth.users where id = '${claims.sub}'`);
      return guest ? json(200, { id: claims.sub, is_anonymous: guest === 't' }) : json(403, { error_code: 'user_not_found' });
    }
    const id = /^\/auth\/v1\/admin\/users\/([0-9a-f-]{36})$/.exec(path)?.[1];
    if (method !== 'DELETE' || !id || bearer !== SECRET) return json(401, {});
    const gone = value(`with d as (delete from auth.users where id = '${id}' returning 1) select count(*) from d`);
    return gone === '1' ? json(200, {}) : json(404, { error_code: 'user_not_found' });
  };

  const logs = [];
  const handler = createHandler({ url: 'http://auth.test', secretKey: SECRET, fetch: authServer, log: (e) => logs.push(e) });
  const ask = async (token, body = { confirm: 'DELETE' }, method = 'POST') => {
    const res = await handler(
      new Request('http://functions.test/delete-account', {
        method,
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body: method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      }),
    );
    return { status: res.status, body: await res.json() };
  };

  // ---- People with something in every table ----------------------------------
  const owner = (table) => (table === 'profiles' ? 'id' : 'user_id');
  /** One query for all tables: each one from here starts a process in Docker. */
  const ofAll = (id, what) =>
    value(TABLES.map((x) => `select ${what} from public.${x} r where ${owner(x)} = '${id}'`).join(' union all ')).split('\n');
  const rows = (id) => ofAll(id, 'count(*)').map(Number);
  const content = (id) => ofAll(id, `count(*) || ':' || coalesce(md5(string_agg(r::text, '|' order by r::text)), '')`).join();
  const person = async (guest = false) => {
    const id = addUser('Asia/Kolkata');
    if (guest) value(`update auth.users set is_anonymous = true where id = '${id}'`);
    const med = randomUUID();
    const kept = await call(id, 'POST', '/medications', { id: med, name: 'Testalin' });
    if (kept.status !== 201) throw new Error(`setup: ${JSON.stringify(kept)}`);
    const plan = await t.rpc(id, 'save_medication_schedule', {
      p_id: randomUUID(), p_medication_id: med, p_expected_version: null, p_frequency_type: 'daily',
      p_interval_days: null, p_days_of_week: null, p_timezone_mode: 'home', p_timezone: 'Asia/Kolkata',
      p_start_date: '2026-01-01', p_end_date: null, p_slots: [{ id: randomUUID(), local_time: '08:00', label: null, sort_order: 0 }],
    });
    if (plan.status >= 300) throw new Error(`setup: ${JSON.stringify(plan)}`);
    const dose = await send(id, { ...doseOf(med), answers: [taken()] });
    if (dose.status !== 200) throw new Error(`setup: ${JSON.stringify(dose)}`);
    // A deleted medication is still a row, and must go too.
    const other = randomUUID();
    await call(id, 'POST', '/medications', { id: other, name: 'Placebozol' });
    await step(id, 'medication', 'delete', 1, { id: other });
    const r = rows(id);
    if (r.some((n) => n === 0)) throw new Error(`setup leaves a table empty: ${r}`);
    return { id, med };
  };

  const a = await person();
  const b = await person();
  const before = { a: content(a.id), b: content(b.id) };
  const unchanged = () => content(a.id) === before.a && content(b.id) === before.b;

  // ---- Refused, and nothing touched ------------------------------------------
  const refused = async (label, status, error, ...args) => {
    requests.length = 0;
    const r = await ask(...args);
    ok(label, r.status === status && r.body.error === error && unchanged() && !requests.some((q) => q.startsWith('DELETE')), r);
  };
  await refused('only POST', 405, 'post_only', tokenOf(a.id), null, 'GET');
  await refused('signed out', 401, 'signed_out', null);
  await refused('a made-up token', 401, 'signed_out', 'abc');
  await refused('an expired token', 401, 'signed_out', tokenOf(a.id, { exp: now() - 5 }));
  const [h, , s] = tokenOf(b.id).split('.');
  await refused('a token changed to someone else', 401, 'signed_out', `${h}.${tokenOf(a.id).split('.')[1]}.${s}`);
  await refused('no confirmation', 400, 'not_confirmed', tokenOf(a.id), {});
  await refused('another confirmation', 400, 'not_confirmed', tokenOf(a.id), { confirm: 'delete' });
  await refused('not JSON', 400, 'not_confirmed', tokenOf(a.id), 'DELETE');
  await refused('a user id in the request', 400, 'not_confirmed', tokenOf(a.id), { confirm: 'DELETE', user_id: b.id });
  const amr = (method, ago) => ({ amr: [{ method, timestamp: now() - ago }] });
  await refused('signed in too long ago', 403, 'sign_in_again', tokenOf(a.id, amr('password', 605)));
  await refused('only an email link', 403, 'sign_in_again', tokenOf(a.id, amr('otp', 5)));
  await refused('only a renewed token', 403, 'sign_in_again', tokenOf(a.id, amr('token_refresh', 5)));
  await refused('a sign-in from the future', 403, 'sign_in_again', tokenOf(a.id, amr('password', -300)));
  await refused('no sign-in time at all', 403, 'sign_in_again', tokenOf(a.id, { amr: null }));
  await refused('an unreadable sign-in time', 403, 'sign_in_again', tokenOf(a.id, { amr: ['password'] }));
  await refused('a registered user whose token says guest', 403, 'sign_in_again', guestOf(a.id));

  // ---- The Auth server in trouble --------------------------------------------
  const inTrouble = async (label, f) => {
    fault = f;
    const r = await ask(tokenOf(a.id));
    fault = null;
    ok(label, r.status === 503 && r.body.error === 'try_again' && unchanged(), r);
  };
  await inTrouble('the user can’t be checked: nothing deleted', (m) => m === 'GET' && json(500, {}));
  await inTrouble('no connection: nothing deleted', () => Promise.reject(new TypeError('fetch failed')));
  await inTrouble('an answer without a user: nothing deleted', (m) => m === 'GET' && json(200, {}));
  await inTrouble('the deletion fails: nothing deleted', (m) => m === 'DELETE' && json(500, {}));

  // ---- Deleted ---------------------------------------------------------------
  const tokenA = tokenOf(a.id);
  const both = await Promise.all([ask(tokenA), ask(tokenA)]);
  ok('asking twice at once is fine', both.every((r) => r.status === 200 && r.body.deleted === true), both);
  ok('every row of the account is gone', rows(a.id).every((n) => n === 0), rows(a.id));
  ok('the other person’s rows are the same as before', content(b.id) === before.b, rows(b.id));
  const again = await ask(tokenA);
  ok('asking again says it is done', again.status === 200 && again.body.deleted === true, again);

  // ---- The old token still opens the API until it runs out ---------------------
  const read = await Promise.all(TABLES.filter((x) => x !== 'dose_sync_state').map((x) => call(a.id, 'GET', `/${x}?select=*`)));
  ok('an old token reads nothing', read.every((r) => r.status >= 400 || r.data.length === 0), read.map((r) => r.status));
  const writes = [
    await call(a.id, 'POST', '/profiles', { id: a.id }),
    await call(a.id, 'POST', '/medications', { id: randomUUID(), name: 'Back again' }),
    await send(a.id, { ...doseOf(a.med), answers: [taken()] }),
  ];
  ok('an old token brings nothing back', rows(a.id).every((n) => n === 0), writes.map((r) => r.status));

  const g = await person(true);
  const gone = await ask(guestOf(g.id));
  ok('a guest needs no new sign-in', gone.status === 200 && rows(g.id).every((n) => n === 0), gone);
  const o = await person();
  const viaGoogle = await ask(tokenOf(o.id, amr('oauth', 30)));
  ok('a recent Google or Apple sign-in counts', viaGoogle.status === 200 && rows(o.id).every((n) => n === 0), viaGoogle);
  ok('the other person is still untouched', content(b.id) === before.b, rows(b.id));

  const ids = [a.id, b.id, g.id, o.id, SECRET, 'Bearer'];
  ok('the log names nobody', logs.length > 0 && !ids.some((x) => logs.join().includes(x)), logs);
  return t.passes;
}
