/**
 * In-memory stand-in for the Supabase REST API, for screen tests. It answers
 * the requests the repositories really send and applies the same version rule;
 * the real rules are tested against Postgres in supabase/tests.
 */
import { createClient } from '@supabase/supabase-js';

type Row = Record<string, unknown> & { id: string; version: number; deleted_at: string | null };
const STAMP = '2026-01-01T00:00:00+00:00';
const sync = { user_id: 'user-1', is_active: true, version: 1, deleted_at: null, created_at: STAMP, updated_at: STAMP };

export const MED_ID = 'aaaaaaaa-0000-4000-8000-000000000001';

export function createFakeServer() {
  const medications: Row[] = [];
  const schedules: (Row & { slots: Row[] })[] = [];
  const calls: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
  /** 'offline' = never arrives; 'lost-reply' = is applied but the answer is lost; 'hang' = no answer. */
  let fault: 'offline' | 'lost-reply' | 'hang' | null = null;
  /** The server refuses to list the active schedules. */
  let readFails = false;

  const json = (status: number, body: unknown, headers = {}) =>
    new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  const refuse = (code: string) => json(code === 'PT409' ? 409 : 400, { code, message: 'refused' });

  const save = (b: Record<string, any>) => {
    const current = schedules.find((s) => s.medication_id === b.p_medication_id && !s.deleted_at);
    const expected = b.p_expected_version as number | null;
    if (expected === null ? current : current?.id !== b.p_id || current?.version !== expected) {
      return refuse('PT409');
    }
    const slots = (b.p_slots as { id: string; local_time: string; label: string | null }[]).map((x, i) => {
      const old = current?.slots.find((o) => o.id === x.id);
      const changed = old && (old.local_time !== `${x.local_time}:00` || old.label !== x.label);
      return {
        ...sync, effective_from: STAMP, ...old, id: x.id, schedule_id: b.p_id,
        local_time: `${x.local_time}:00`, label: x.label, sort_order: i,
        version: old ? old.version + (changed ? 1 : 0) : 1,
      } as Row;
    });
    const row = {
      ...sync, effective_from: STAMP, ...current, id: b.p_id, medication_id: b.p_medication_id,
      frequency_type: b.p_frequency_type, interval_days: b.p_interval_days, days_of_week: b.p_days_of_week,
      timezone_mode: b.p_timezone_mode, timezone: current?.timezone ?? b.p_timezone,
      start_date: b.p_start_date, end_date: b.p_end_date, version: (expected ?? 0) + 1, slots,
    } as Row & { slots: Row[] };
    if (current) schedules.splice(schedules.indexOf(current), 1, row);
    else schedules.push(row);
    return json(200, row);
  };

  const answer = (method: string, url: URL, body: Record<string, any> | null) => {
    if (url.pathname.endsWith('/rpc/save_medication_schedule')) return save(body!);
    const table: Row[] = url.pathname.endsWith('/medications') ? medications : schedules;
    if (method === 'POST') {
      if (table.some((r) => r.id === body!.id)) return refuse('23505');
      const row = { ...sync, color: null, icon: null, ...body } as unknown as Row;
      table.push(row);
      return json(201, row);
    }
    const found = table.filter((r) =>
      ['id', 'version', 'medication_id', 'deleted_at', 'is_active'].every((k) => {
        const want = url.searchParams.get(k);
        return !want || (want === 'is.null' ? r[k] === null : String(r[k]) === want.replace('eq.', ''));
      }),
    );
    if (method === 'PATCH') {
      for (const r of found) {
        Object.assign(r, body);
        if (table === medications && body!.is_active === false) {
          schedules.filter((s) => s.medication_id === r.id && s.is_active)
            .forEach((s) => Object.assign(s, { is_active: false, version: s.version + 1 }));
        }
      }
      if (!url.searchParams.get('select')) {
        return new Response(null, { status: 204, headers: { 'content-range': `*/${found.length}` } });
      }
    }
    if (!url.searchParams.get('medication.is_active')) return json(200, found);
    if (readFails) return refuse('XX000');
    // Active schedules joined to their medication, as reminders read them.
    const joined = found.map((r) => ({
      ...r,
      medication: medications.find((m) => m.id === r.medication_id && m.is_active && !m.deleted_at),
    }));
    const active = joined.filter((r) => r.medication);
    return json(200, active, { 'content-range': `*/${active.length}` });
  };

  const client = createClient('http://test.local', 'anon', {
    auth: { persistSession: false, autoRefreshToken: false },
    db: { retry: false } as never,
    global: {
      fetch: (async (input: string, init: RequestInit) => {
        const url = new URL(String(input));
        const method = init.method ?? 'GET';
        const body = init.body ? JSON.parse(String(init.body)) : null;
        calls.push({ method, path: url.pathname.replace('/rest/v1/', ''), body });
        if (fault === 'hang') return new Promise(() => undefined);
        if (fault === 'offline') throw new TypeError('Network request failed');
        const reply = answer(method, url, body);
        if (fault === 'lost-reply' && method !== 'GET') throw new TypeError('Network request failed');
        return reply;
      }) as never,
    },
  });

  return {
    client,
    medications,
    schedules,
    calls,
    writes: () => calls.filter((c) => c.method !== 'GET'),
    setFault: (f: typeof fault) => {
      fault = f;
    },
    setReadFails: (f: boolean) => {
      readFails = f;
    },
    addMedication: (over: Record<string, unknown> = {}) =>
      medications.push({
        ...sync, id: MED_ID, name: 'Testacillin', generic_name: null, dosage_amount: null, dosage_unit: null,
        form: null, route: null, instructions: null, color: null, icon: null, notes: null,
        start_date: null, end_date: null, ...over,
      }),
    addSchedule: (over: Record<string, unknown> = {}, times: [string, string][] = [['slot-1', '08:00'], ['slot-2', '20:00']]) => {
      save({
        p_id: 'schedule-1', p_medication_id: MED_ID, p_expected_version: null, p_frequency_type: 'daily',
        p_interval_days: null, p_days_of_week: null, p_timezone_mode: 'home', p_timezone: 'Asia/Kolkata',
        p_start_date: '2026-01-01', p_end_date: null,
        p_slots: times.map(([id, local_time]) => ({ id, local_time, label: null })),
      });
      Object.assign(schedules[schedules.length - 1]!, over);
    },
  };
}
export type FakeServer = ReturnType<typeof createFakeServer>;
