/**
 * Single redacting logger (SECURITY.md §6). Clinical payloads, med names,
 * doses, statuses, emails, and tokens must NEVER be passed here.
 * Permitted: operation names, entity types, counts, error codes/messages
 * after scrubbing. `console.*` elsewhere in src/ is discouraged by lint.
 */
const SENSITIVE_KEY = /token|password|secret|email|dose|medication|status|occurrence/i;

function scrub(args: unknown[]): unknown[] {
  return args.map((a) => {
    if (a && typeof a === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(a as Record<string, unknown>)) {
        out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : v;
      }
      return out;
    }
    return a;
  });
}

export const logger = {
  // eslint-disable-next-line no-console -- this module IS the logging entry point
  info: (...args: unknown[]) => console.log('[medi]', ...scrub(args)),
  warn: (...args: unknown[]) => console.warn('[medi]', ...scrub(args)),
  error: (...args: unknown[]) => console.error('[medi]', ...scrub(args)),
};
