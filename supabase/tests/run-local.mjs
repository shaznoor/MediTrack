/**
 * Applies every migration to a disposable Postgres container, runs the security
 * tests against it, then the sync tests through a disposable PostgREST (the
 * API layer Supabase uses). Never connects to a Supabase project.
 * Needs Docker. Run from the repo root: node supabase/tests/run-local.mjs
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runSyncApiTests } from './sync-api.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const image = process.env.PG_IMAGE ?? 'postgres:17-alpine';
const apiImage = process.env.POSTGREST_IMAGE ?? 'postgrest/postgrest:v13.0.4';
const name = `meditrack-db-test-${process.pid}`;
const api = `${name}-api`;
const docker = (args, input) =>
  execFileSync('docker', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const PSQL = ['exec', '-i', name, 'sh', '-c', 'psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -qAt 2>&1'];
const sql = (text) => docker(PSQL, text);
const psql = (file) => sql(readFileSync(file, 'utf8'));
/** For a transaction that must still be open while something else happens. */
const sqlAsync = (text) =>
  new Promise((resolve, reject) => {
    const p = spawn('docker', PSQL, { stdio: ['pipe', 'ignore', 'inherit'] });
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`psql exited with ${code}`))));
    p.stdin.end(text);
  });

/** Starts PostgREST on this computer only, with a secret made for this run. Returns its address. */
async function startApi(secret) {
  sql('create role authenticator login noinherit; grant anon, authenticated to authenticator;');
  docker([
    'run', '--rm', '-d', '--name', api, '--network', name, '-p', '127.0.0.1::3000',
    '-e', `PGRST_DB_URI=postgres://authenticator@${name}/postgres`,
    '-e', 'PGRST_DB_SCHEMAS=public',
    '-e', 'PGRST_DB_ANON_ROLE=anon',
    '-e', 'PGRST_DB_MAX_ROWS=1000',
    '-e', `PGRST_JWT_SECRET=${secret}`,
    apiImage,
  ]);
  const url = `http://127.0.0.1:${docker(['port', api, '3000']).trim().split(':').pop()}`;
  for (let i = 0; i < 60; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return url;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('PostgREST did not start');
}

docker(['network', 'create', name]);
let failed = false;
try {
  docker(['run', '--rm', '-d', '--name', name, '--network', name, '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', image]);
  // TCP only opens once the image's init phase is over.
  for (let i = 0; ; i++) {
    try {
      docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']);
      break;
    } catch (e) {
      if (i > 60) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const migrations = join(here, '../migrations');
  psql(join(here, 'bootstrap.sql'));
  for (const f of readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()) {
    psql(join(migrations, f));
    console.log(`applied ${f}`);
  }
  psql(join(here, 'helpers.sql'));
  const passes = [];
  for (const f of ['medications_security.sql', 'schedules_security.sql']) {
    const found = psql(join(here, f)).match(/PASS .*/g) ?? [];
    console.log(`\n${f}\n${found.join('\n')}`);
    passes.push(...found);
  }
  const secret = randomBytes(32).toString('hex');
  const synced = await runSyncApiTests({ url: await startApi(secret), secret, sql, sqlAsync });
  console.log(`\nsync-api.mjs\n${synced.join('\n')}`);
  passes.push(...synced);
  console.log(`\n${passes.length} database checks passed`);
} catch (e) {
  failed = true;
  console.error(e.stdout || e.stderr || e);
} finally {
  for (const c of [['rm', '-f', api], ['rm', '-f', name], ['network', 'rm', name]]) {
    try {
      docker(c);
    } catch {
      // Never started.
    }
  }
}
process.exit(failed ? 1 : 0);
