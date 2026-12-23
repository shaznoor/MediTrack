/**
 * Deletes the account of the person who asks, for good.
 * Design: docs/ACCOUNT_DELETION_EXPORT_PLAN.md §4.
 *
 * Whose account it is comes only from the sign-in, which the Auth server checks.
 * Removing the Auth user removes every row of theirs (on delete cascade).
 * No Deno import here, so the tests can run it in Node.
 */
export interface Settings {
  /** The project's own address. */
  url: string;
  /** The server-only key. It must never leave this function. */
  secretKey: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Only what happened, never who. */
  log?: (event: string) => void;
}

/** How long ago someone may have proved who they are. */
export const RECENT_SECONDS = 10 * 60;
/** Ways of signing in that prove it. An email link or a renewed token doesn't count. */
const PROOFS = ['password', 'oauth'];
const CLOCK_SLACK_SECONDS = 60;
const TIMEOUT_MS = 10_000;

const answer = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
const refuse = (status: number, error: string) => answer(status, { error });

/** When this sign-in last proved who it is, in seconds. Only for a token the Auth server has accepted. */
function lastProof(token: string): number {
  try {
    const part = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const { amr } = JSON.parse(atob(part)) as { amr?: { method?: unknown; timestamp?: unknown }[] };
    return Math.max(
      -Infinity,
      ...(amr ?? [])
        .filter((a) => PROOFS.includes(a.method as string) && typeof a.timestamp === 'number')
        .map((a) => a.timestamp as number),
    );
  } catch {
    return -Infinity;
  }
}

export function createHandler({
  url,
  secretKey,
  fetch: send = fetch,
  now = Date.now,
  log = () => undefined,
}: Settings) {
  const auth = (method: string, path: string, bearer: string) =>
    send(`${url}/auth/v1${path}`, {
      method,
      headers: { apikey: secretKey, authorization: `Bearer ${bearer}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return refuse(405, 'post_only');
    const token = /^Bearer (\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    if (!token) return refuse(401, 'signed_out');

    // Exactly this and nothing else: a user id in the request is refused, not ignored.
    const body: unknown = await req.json().catch(() => null);
    if (
      typeof body !== 'object' ||
      body === null ||
      Object.keys(body).join() !== 'confirm' ||
      (body as { confirm: unknown }).confirm !== 'DELETE'
    ) {
      return refuse(400, 'not_confirmed');
    }

    try {
      const asked = await auth('GET', '/user', token);
      const user = (await asked.json().catch(() => null)) as Record<string, unknown> | null;
      if (!asked.ok) {
        // A genuine token of someone who no longer exists: an earlier request did it.
        if ([user?.error_code, user?.code].includes('user_not_found')) {
          return answer(200, { deleted: true });
        }
        if (asked.status === 401 || asked.status === 403) return refuse(401, 'signed_out');
        log('delete_account_unavailable');
        return refuse(503, 'try_again');
      }
      const id = user?.id;
      if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) {
        log('delete_account_unavailable');
        return refuse(503, 'try_again');
      }

      // A guest has nothing to prove it with. The Auth server says who is one, not the token.
      if (user?.is_anonymous !== true) {
        const age = now() / 1000 - lastProof(token);
        if (!(age <= RECENT_SECONDS && age >= -CLOCK_SLACK_SECONDS)) {
          return refuse(403, 'sign_in_again');
        }
      }

      const done = await auth('DELETE', `/admin/users/${id}`, secretKey);
      // 404: a second request at the same moment was first.
      if (!done.ok && done.status !== 404) {
        log('delete_account_failed');
        return refuse(503, 'try_again');
      }
      log('account_deleted');
      return answer(200, { deleted: true });
    } catch {
      // Not reached, or too late to know. Asking again is safe.
      log('delete_account_unavailable');
      return refuse(503, 'try_again');
    }
  };
}
