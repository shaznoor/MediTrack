/**
 * Runs the security tests against a disposable copy of the server, then the
 * sync tests through its API (see local-server.mjs). Never connects to a
 * Supabase project. Needs Docker. From the repo root: node supabase/tests/run-local.mjs
 */
import { startLocalServer } from './local-server.mjs';
import { runSyncApiTests } from './sync-api.mjs';

let server;
let failed = false;
try {
  server = await startLocalServer();
  server.migrations.forEach((f) => console.log(`applied ${f}`));
  server.runFile('helpers.sql');
  const passes = [];
  for (const f of ['medications_security.sql', 'schedules_security.sql']) {
    const found = server.runFile(f).match(/PASS .*/g) ?? [];
    console.log(`\n${f}\n${found.join('\n')}`);
    passes.push(...found);
  }
  await server.startApi();
  const synced = await runSyncApiTests(server);
  console.log(`\nsync-api.mjs\n${synced.join('\n')}`);
  passes.push(...synced);
  console.log(`\n${passes.length} database checks passed`);
} catch (e) {
  failed = true;
  console.error(e.stdout || e.stderr || e);
} finally {
  server?.stop();
}
process.exit(failed ? 1 : 0);
