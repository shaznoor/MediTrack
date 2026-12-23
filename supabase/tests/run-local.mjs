/**
 * Runs the security tests against a disposable copy of the server, then the
 * sync, plan, dose and account deletion tests through its API (see local-server.mjs). Never connects to a
 * Supabase project. Needs Docker. From the repo root: node supabase/tests/run-local.mjs
 */
import { runDeleteAccountTests } from './delete-account-api.mjs';
import { runDoseApiTests } from './doses-api.mjs';
import { startLocalServer } from './local-server.mjs';
import { runPlanApiTests, seedBeforePlanHistory } from './plans-api.mjs';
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

  // The checks above expect an empty database; these bring rows from before their migration.
  server.stop();
  let seeded;
  server = await startLocalServer({
    before: { 'dose_tracking.sql': (s) => (seeded = seedBeforePlanHistory(s)) },
  });
  await server.startApi();
  for (const [name, run] of [['plans-api.mjs', runPlanApiTests], ['doses-api.mjs', runDoseApiTests], ['delete-account-api.mjs', runDeleteAccountTests]]) {
    const found = await run(server, seeded);
    console.log(`\n${name}\n${found.join('\n')}`);
    passes.push(...found);
  }
  console.log(`\n${passes.length} database checks passed`);
} catch (e) {
  failed = true;
  console.error(e.stdout || e.stderr || e);
} finally {
  server?.stop();
}
process.exit(failed ? 1 : 0);
