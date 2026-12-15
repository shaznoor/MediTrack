/**
 * Applies every migration to a disposable Postgres container and runs the
 * security tests against it. Never connects to a Supabase project.
 * Needs Docker. Run from the repo root: node supabase/tests/run-local.mjs
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const image = process.env.PG_IMAGE ?? 'postgres:17-alpine';
const name = `meditrack-db-test-${process.pid}`;
const docker = (args, input) =>
  execFileSync('docker', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const psql = (file) =>
  docker(
    ['exec', '-i', name, 'sh', '-c', 'psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -qAt 2>&1'],
    readFileSync(file, 'utf8'),
  );

docker(['run', '--rm', '-d', '--name', name, '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', image]);
let failed = false;
try {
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
  console.log(`\n${passes.length} database checks passed`);
} catch (e) {
  failed = true;
  console.error(e.stdout || e.stderr || e);
} finally {
  docker(['rm', '-f', name]);
}
process.exit(failed ? 1 : 0);
