/**
 * Phase 3 medication tests: validation, list/status logic, and the repository
 * (real supabase-js client, scripted HTTP replies). Fictional data only.
 * Row-level security is tested against Postgres in supabase/tests.
 * Run: node --test scripts/tests/medications.test.mjs (from apps/mobile).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createClient } from '@supabase/supabase-js';

import { loadTs } from './load-ts.mjs';

const { medicationInputSchema } = loadTs('../../packages/validation/src/index.ts');
const domain = loadTs('src/domain/medication.ts');
const { createSupabaseMedicationRepository, MedicationError } = loadTs(
  'src/data/medication-repository.ts',
);

const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const values = (over = {}) => ({ ...domain.EMPTY_MEDICATION_FORM, name: 'Testacillin', ...over });
const parse = (over) => medicationInputSchema.safeParse(values(over));
const problems = (over) => {
  const r = parse(over);
  assert.equal(r.success, false, 'expected validation to fail');
  return Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message]));
};

// ---- Validation -------------------------------------------------------------

test('validation: a name alone is enough; blanks become null', () => {
  assert.deepEqual(parse({ name: '  Testacillin  ', notes: '   ' }).data, {
    name: 'Testacillin',
    genericName: null,
    dosageAmount: null,
    dosageUnit: null,
    form: null,
    route: null,
    instructions: null,
    notes: null,
    startDate: null,
    endDate: null,
  });
});

test('validation: a complete medication is accepted', () => {
  const r = parse({
    genericName: 'testa',
    dosageAmount: '2.5',
    dosageUnit: 'mg',
    form: 'cream',
    route: 'topical',
    startDate: '2026-01-01',
    endDate: '2026-01-01',
  });
  assert.equal(r.success, true);
  assert.equal(r.data.dosageAmount, 2.5);
});

test('validation: missing and whitespace-only names are refused', () => {
  assert.equal(problems({ name: '' }).name, 'Enter the medication name');
  assert.equal(problems({ name: '  \n ' }).name, 'Enter the medication name');
  assert.equal(medicationInputSchema.safeParse({ ...values(), name: undefined }).success, false);
});

test('validation: length limits match the database', () => {
  for (const [field, max] of [
    ['name', 120],
    ['genericName', 120],
    ['dosageUnit', 20],
    ['instructions', 500],
    ['notes', 1000],
  ]) {
    const amount = { dosageAmount: '1' };
    assert.equal(parse({ ...amount, [field]: 'a'.repeat(max) }).success, true, `${field} at max`);
    assert.ok(problems({ ...amount, [field]: 'a'.repeat(max + 1) })[field], `${field} over max`);
  }
});

test('validation: ambiguous or impossible strengths are refused, never guessed', () => {
  for (const bad of ['0', '-1', '1,000', '2,5', '1e3', 'abc', '1.2345', '12345678', '.', 'NaN']) {
    assert.ok(problems({ dosageAmount: bad }).dosageAmount, bad);
  }
  assert.ok(problems({ dosageUnit: 'mg' }).dosageAmount, 'unit without amount');
  assert.equal(parse({ dosageAmount: '500' }).success, true, 'amount without unit');
});

test('validation: date range and real calendar dates', () => {
  assert.ok(problems({ startDate: '2026-02-02', endDate: '2026-02-01' }).endDate);
  assert.ok(problems({ startDate: '2026-02-30' }).startDate);
  assert.equal(parse({ endDate: '2026-02-01' }).success, true, 'end date alone');
});

test('validation: unsupported form and route are refused', () => {
  assert.ok(problems({ form: 'potion' }).form);
  assert.ok(problems({ route: 'telepathy' }).route);
});

// ---- Domain -----------------------------------------------------------------

const med = (over = {}) => ({
  id: ID,
  userId: 'u',
  name: 'Testacillin',
  genericName: null,
  dosageAmount: null,
  dosageUnit: null,
  form: null,
  route: null,
  instructions: null,
  color: null,
  icon: null,
  notes: null,
  startDate: null,
  endDate: null,
  isActive: true,
  version: 1,
  deletedAt: null,
  createdAt: '2026-01-01T00:00:00+00:00',
  updatedAt: '2026-01-01T00:00:00+00:00',
  ...over,
});

test('domain: filter, search and sort', () => {
  const list = [
    med({ id: '1', name: 'beta', updatedAt: '2026-01-03T00:00:00+00:00' }),
    med({ id: '2', name: 'Alpha', genericName: 'Zed', updatedAt: '2026-01-01T00:00:00+00:00' }),
    med({ id: '3', name: 'Gone', isActive: false }),
  ];
  const ids = (o) =>
    domain
      .selectMedications(list, { filter: 'active', sort: 'name', search: '', ...o })
      .map((m) => m.id);
  assert.deepEqual(ids({}), ['2', '1']);
  assert.deepEqual(ids({ sort: 'updated' }), ['1', '2']);
  assert.deepEqual(ids({ filter: 'archived' }), ['3']);
  assert.deepEqual(ids({ search: ' BET ' }), ['1']);
  assert.deepEqual(ids({ search: 'zed' }), ['2']);
  assert.deepEqual(ids({ search: 'gone' }), []);
});

test('domain: status uses only the dates the user entered', () => {
  const status = (o) => domain.medicationStatus(med(o), '2026-06-15');
  assert.equal(status({}), 'active');
  assert.equal(status({ startDate: '2026-06-15', endDate: '2026-06-15' }), 'active');
  assert.equal(status({ startDate: '2026-06-16' }), 'upcoming');
  assert.equal(status({ endDate: '2026-06-14' }), 'ended');
  assert.equal(status({ endDate: '2026-06-14', isActive: false }), 'archived');
});

test('domain: summary leaves out what is unknown', () => {
  assert.equal(domain.medicationSummary(med()), null);
  assert.equal(domain.medicationSummary(med({ form: 'tablet' })), 'Tablet');
  assert.equal(
    domain.medicationSummary(med({ dosageAmount: 500, dosageUnit: 'mg', form: 'tablet' })),
    '500 mg · Tablet',
  );
});

test('domain: form values survive a round trip', () => {
  const m = med({ dosageAmount: 2.5, dosageUnit: 'ml', form: 'liquid', startDate: '2026-01-01' });
  const out = medicationInputSchema.parse(domain.toFormValues(m));
  assert.deepEqual(domain.changedFieldLabels(m, { ...m, ...out }), []);
  assert.deepEqual(domain.changedFieldLabels(m, { ...m, notes: 'x', version: 2 }), ['Notes']);
});

// ---- Repository ---------------------------------------------------------------

const row = (over = {}) => ({
  id: ID,
  user_id: 'u',
  name: 'Testacillin',
  generic_name: null,
  dosage_amount: null,
  dosage_unit: null,
  form: null,
  route: null,
  instructions: null,
  color: null,
  icon: null,
  notes: null,
  start_date: null,
  end_date: null,
  is_active: true,
  version: 1,
  deleted_at: null,
  created_at: '2026-01-01T00:00:00+00:00',
  updated_at: '2026-01-01T00:00:00+00:00',
  ...over,
});
const input = (over) => medicationInputSchema.parse(values(over));

/** Each reply answers one request in order: [status, body, headers] or an Error to throw. */
function setup(...replies) {
  const calls = [];
  const logged = [];
  const client = createClient('http://test.local', 'anon', {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { retry: false },
    global: {
      fetch: async (url, init) => {
        const u = new URL(url);
        calls.push({
          method: init.method,
          path: u.pathname,
          query: Object.fromEntries(u.searchParams),
          body: init.body ? JSON.parse(init.body) : null,
        });
        const reply = replies.shift();
        assert.ok(reply, `unexpected request ${init.method} ${u.pathname}`);
        if (reply instanceof Error) throw reply;
        const [status, body, headers] = reply;
        return new Response(body === null ? null : JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json', ...headers },
        });
      },
    },
  });
  const repo = createSupabaseMedicationRepository(
    () => client,
    (kind, op) => logged.push([op, kind]),
  );
  return { repo, calls, logged, replies };
}
const failsWith = (kind) => (e) => {
  assert.ok(e instanceof MedicationError, String(e));
  assert.equal(e.kind, kind);
  return true;
};

test('repository: list excludes deleted rows', async () => {
  const { repo, calls } = setup([200, [row()]]);
  const [m] = await repo.list();
  assert.equal(m.name, 'Testacillin');
  assert.equal(m.isActive, true);
  assert.equal(calls[0].path, '/rest/v1/medications');
  assert.equal(calls[0].query.deleted_at, 'is.null');
});

test('repository: get returns one medication, or not-found', async () => {
  const { repo, calls } = setup([200, [row()]], [200, []]);
  assert.equal((await repo.get(ID)).id, ID);
  assert.equal(calls[0].query.id, `eq.${ID}`);
  await assert.rejects(repo.get(ID), failsWith('not-found'));
});

test('repository: create never sends an owner', async () => {
  const { repo, calls } = setup([201, row()]);
  await repo.create(ID, input());
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].body.id, ID);
  assert.ok(!('user_id' in calls[0].body));
});

test('repository: retrying a create that had landed does not duplicate it', async () => {
  const duplicate = [409, { code: '23505', message: 'duplicate key' }];
  const same = setup(duplicate, [200, [row()]]);
  assert.equal((await same.repo.create(ID, input())).version, 1);

  // Edited between attempts: the newest text must win, not the first attempt's.
  const edited = setup(duplicate, [200, [row()]], [200, [row({ notes: 'new', version: 2 })]]);
  assert.equal((await edited.repo.create(ID, input({ notes: 'new' }))).notes, 'new');
  assert.equal(edited.calls[2].method, 'PATCH');
  assert.equal(edited.calls[2].query.version, 'eq.1');
});

test('repository: retrying a create never overwrites a change made since', async () => {
  const duplicate = [409, { code: '23505', message: 'duplicate key' }];
  const conflicts = (repo) =>
    assert.rejects(repo.create(ID, input({ notes: 'mine' })), (e) => {
      failsWith('conflict')(e);
      assert.equal(e.current.notes, 'theirs');
      return true;
    });

  const changed = setup(duplicate, [200, [row({ notes: 'theirs', version: 2 })]]);
  await conflicts(changed.repo);
  assert.deepEqual(changed.calls.map((c) => c.method), ['POST', 'GET'], 'no write was attempted');

  // Changed between our read and our write: the version filter still catches it.
  const raced = setup(
    duplicate,
    [200, [row()]],
    [200, []],
    [200, [row({ notes: 'theirs', version: 2 })]],
  );
  await conflicts(raced.repo);
});

test('repository: update matches the expected version and bumps it', async () => {
  const { repo, calls } = setup([200, [row({ notes: 'n', version: 4 })]]);
  assert.equal((await repo.update(ID, 3, input({ notes: 'n' }))).version, 4);
  assert.equal(calls[0].method, 'PATCH');
  assert.equal(calls[0].query.version, 'eq.3');
  assert.equal(calls[0].query.deleted_at, 'is.null');
  assert.equal(calls[0].body.version, 4);
  assert.ok(!('user_id' in calls[0].body) && !('id' in calls[0].body));
});

test('repository: a newer server version is a conflict and is not overwritten', async () => {
  const { repo, calls } = setup([200, []], [200, [row({ notes: 'theirs', version: 5 })]]);
  await assert.rejects(repo.update(ID, 3, input({ notes: 'mine' })), (e) => {
    failsWith('conflict')(e);
    assert.equal(e.current.notes, 'theirs');
    return true;
  });
  assert.deepEqual(calls.map((c) => c.method), ['PATCH', 'GET']);
});

test('repository: our own update whose reply was lost is not a conflict', async () => {
  const { repo } = setup([200, []], [200, [row({ notes: 'mine', version: 4 })]]);
  assert.equal((await repo.update(ID, 3, input({ notes: 'mine' }))).version, 4);
});

test('repository: updating a missing medication is not-found', async () => {
  const { repo } = setup([200, []], [200, []]);
  await assert.rejects(repo.update(ID, 1, input()), failsWith('not-found'));
});

test('repository: archive and restore change only the active flag', async () => {
  const { repo, calls } = setup(
    [200, [row({ is_active: false, version: 2 })]],
    [200, [row({ version: 3 })]],
  );
  assert.equal((await repo.setActive(ID, 1, false)).isActive, false);
  assert.equal((await repo.setActive(ID, 2, true)).isActive, true);
  assert.deepEqual(calls[0].body, { is_active: false, version: 2 });
});

test('repository: delete is a version-checked soft delete', async () => {
  const { repo, calls } = setup([204, null, { 'content-range': '*/1' }]);
  await repo.remove(ID, 2);
  assert.equal(calls[0].method, 'PATCH');
  assert.equal(calls[0].query.version, 'eq.2');
  assert.ok(calls[0].body.deleted_at);

  const none = [204, null, { 'content-range': '*/0' }];
  await assert.rejects(
    setup(none, [200, [row({ version: 9 })]]).repo.remove(ID, 2),
    failsWith('conflict'),
  );
  await setup(none, [200, []]).repo.remove(ID, 2); // already deleted: nothing left to do
});

test('repository: failures map to safe messages and leak nothing', async () => {
  const secret = 'Failing row contains (Testacillin, private note)';
  for (const [reply, kind] of [
    [new TypeError('Network request failed'), 'network'],
    [[401, { code: 'PGRST303', message: 'JWT expired' }], 'auth'],
    [[403, { code: '42501', message: secret }], 'permission'],
    [[400, { code: '23514', message: secret }], 'invalid'],
    [[404, { code: 'PGRST205', message: 'table not in schema cache' }], 'unavailable'],
    [[500, { code: 'XX000', message: secret }], 'unavailable'],
    [[400, { code: 'PGRST100', message: secret }], 'unknown'],
  ]) {
    const { repo, logged } = setup(reply);
    await assert.rejects(repo.create(ID, input()), (e) => {
      failsWith(kind)(e);
      assert.ok(!/Testacillin|private|JWT|schema/.test(e.message), e.message);
      return true;
    });
    assert.deepEqual(logged, [['create', kind]]);
  }
});
