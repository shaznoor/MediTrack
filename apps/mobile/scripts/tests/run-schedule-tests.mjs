/** Runs the engine tests under several machine timezones: results must never depend on it. */
import { spawnSync } from 'node:child_process';

for (const TZ of ['UTC', 'Asia/Kolkata', 'America/New_York', 'Europe/London', 'Pacific/Auckland']) {
  const env = { ...process.env, TZ };
  const check = 'process.stdout.write(Intl.DateTimeFormat().resolvedOptions().timeZone)';
  process.stdout.write(`machine timezone: ${spawnSync(process.execPath, ['-e', check], { env, encoding: 'utf8' }).stdout}` + '\n');
  const run = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=dot', 'scripts/tests/schedule.test.mjs'],
    { env, stdio: 'inherit' },
  );
  if (run.status !== 0) process.exit(1);
}
