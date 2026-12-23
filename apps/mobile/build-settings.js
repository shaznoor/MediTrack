/**
 * Checks which server a build will talk to, before any of its code is packed.
 * metro.config.js runs it, so it covers local, EAS and exported builds alike
 * (docs/DEPLOYMENT.md §5.1). Messages name settings, never their values.
 */
const { Buffer } = require('node:buffer');

/**
 * The production server's host name, for example `abc.supabase.co`. There isn't
 * one yet (OPS-01), so production builds are refused until it is filled in.
 */
const PRODUCTION_HOST = null;

/** What `APP_ENV` may say. eas.json sets it for each build profile. */
const TARGETS = ['development', 'preview', 'production'];

const isLocal = (host) =>
  /^(localhost|.*\.local|\[.*\]|127\..*|10\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*)$/.test(host);

/** A key that skips the server's access rules. It must never be in an app. */
const isSecretKey = (key) => {
  if (key.startsWith('sb_secret_')) return true;
  try {
    const { role } = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString());
    return role !== undefined && role !== 'anon';
  } catch {
    return false;
  }
};

/** Everything wrong with these settings, or an empty list. */
function problemsWith(env, { productionHost = PRODUCTION_HOST } = {}) {
  const url = env.EXPO_PUBLIC_SUPABASE_URL ?? '';
  const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
  if (isSecretKey(key)) {
    return ['EXPO_PUBLIC_SUPABASE_ANON_KEY holds a secret key. Use the publishable key, and replace the secret one if it was shared.'];
  }
  // `expo start` may run without a server; the app then says so itself.
  if (env.NODE_ENV !== 'production') return [];

  const target = env.APP_ENV;
  if (target ? !TARGETS.includes(target) : env.EAS_BUILD) {
    return [`APP_ENV must be one of ${TARGETS.join(', ')}. Set it in the build profile in eas.json.`];
  }

  const problems = [];
  if (!key || key.startsWith('your-')) problems.push('EXPO_PUBLIC_SUPABASE_ANON_KEY is missing.');
  let server = null;
  try {
    server = new URL(url);
  } catch {
    // Reported below.
  }
  if (!server || server.hostname.startsWith('your_')) {
    problems.push('EXPO_PUBLIC_SUPABASE_URL is missing or not a web address.');
    return problems;
  }
  if (server.protocol !== 'https:' && !(target !== 'production' && isLocal(server.hostname))) {
    problems.push('EXPO_PUBLIC_SUPABASE_URL must start with https://.');
  }
  if (target === 'production') {
    if (!productionHost) {
      problems.push('There is no production server yet. Create it (OPS-01), then set PRODUCTION_HOST in build-settings.js.');
    } else if (server.host !== productionHost) {
      problems.push('A production build must use the production server, and EXPO_PUBLIC_SUPABASE_URL is another one.');
    }
  } else if (productionHost && server.host === productionHost) {
    problems.push('Only a production build may use the production server.');
  }
  return problems;
}

/** Stops the build if the settings are wrong. */
function checkBuildSettings(env = process.env) {
  const problems = problemsWith(env);
  if (problems.length === 0) return;
  throw new Error(`Build stopped (${env.APP_ENV ?? 'local'}):\n${problems.map((p) => `  - ${p}`).join('\n')}\nSee docs/DEPLOYMENT.md §5.1.`);
}

module.exports = { checkBuildSettings, problemsWith };
