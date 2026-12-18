/**
 * A disposable copy of the server: Postgres with every migration, and
 * PostgREST, the API layer Supabase uses. Both run in Docker, reachable from
 * this computer only, and are removed afterwards. Never connects to a
 * Supabase project. Needs Docker; without it this fails, it doesn't skip.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const image = process.env.PG_IMAGE ?? 'postgres:17-alpine';
const apiImage = process.env.POSTGREST_IMAGE ?? 'postgrest/postgrest:v13.0.4';
const docker = (args, input) =>
  execFileSync('docker', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** `before`: work to do right before a migration, by the end of its file name, to see what it does with existing rows. */
export async function startLocalServer({ before = {} } = {}) {
  const name = `meditrack-db-test-${process.pid}`;
  const api = `${name}-api`;
  const secret = randomBytes(32).toString('hex');
  const PSQL = ['exec', '-i', name, 'sh', '-c', 'psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -qAt 2>&1'];

  const server = {
    url: '',
    migrations: [],
    sql: (text) => docker(PSQL, text),
    runFile: (file) => docker(PSQL, readFileSync(join(here, file), 'utf8')),
    /** For a transaction that must still be open while something else happens. */
    sqlAsync: (text) =>
      new Promise((resolve, reject) => {
        const p = spawn('docker', PSQL, { stdio: ['pipe', 'ignore', 'inherit'] });
        p.on('error', reject);
        p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`psql exited with ${code}`))));
        p.stdin.end(text);
      }),
    /** A sign-in token for a user; negative seconds make an expired one. */
    token(userId, seconds = 3600) {
      const exp = Math.floor(Date.now() / 1000) + seconds;
      const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: userId, role: 'authenticated', exp })}`;
      return `${head}.${createHmac('sha256', secret).update(head).digest('base64url')}`;
    },
    /** Starts the API. Separate, as the database checks run without it. */
    async startApi() {
      server.sql('create role authenticator login noinherit; grant anon, authenticated to authenticator;');
      docker([
        'run', '--rm', '-d', '--name', api, '--network', name, '-p', '127.0.0.1::3000',
        '-e', `PGRST_DB_URI=postgres://authenticator@${name}/postgres`,
        '-e', 'PGRST_DB_SCHEMAS=public',
        '-e', 'PGRST_DB_ANON_ROLE=anon',
        '-e', 'PGRST_DB_MAX_ROWS=1000',
        '-e', `PGRST_JWT_SECRET=${secret}`,
        apiImage,
      ]);
      server.url = `http://127.0.0.1:${docker(['port', api, '3000']).trim().split(':').pop()}`;
      for (let i = 0; i < 60; i++) {
        if (await fetch(server.url).then((r) => r.ok, () => false)) return server.url;
        await wait(500);
      }
      throw new Error('PostgREST did not start');
    },
    stop() {
      for (const c of [['rm', '-f', api], ['rm', '-f', name], ['network', 'rm', name]]) {
        try {
          docker(c);
        } catch {
          // Never started.
        }
      }
    },
  };

  try {
    docker(['network', 'create', name]);
    docker(['run', '--rm', '-d', '--name', name, '--network', name, '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', image]);
    // TCP only opens once the image's init phase is over.
    for (let i = 0; ; i++) {
      try {
        docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']);
        break;
      } catch (e) {
        if (i > 60) throw e;
        await wait(500);
      }
    }
    server.runFile('bootstrap.sql');
    server.migrations = readdirSync(join(here, '../migrations')).filter((f) => f.endsWith('.sql')).sort();
    for (const f of server.migrations) {
      const name = Object.keys(before).find((n) => f.endsWith(n));
      if (name) before[name](server);
      server.runFile(`../migrations/${f}`);
    }
    return server;
  } catch (e) {
    server.stop();
    throw e;
  }
}
