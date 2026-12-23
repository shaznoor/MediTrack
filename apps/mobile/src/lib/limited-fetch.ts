/** How long one request may take, answer included. React Native itself sets no limit. */
export const REQUEST_TIMEOUT = 15_000;

/**
 * `fetch` that gives up. On a connection that has died without the phone
 * noticing, a request otherwise waits for many minutes. Also stops when one of
 * `signals`, or the caller's own signal, does.
 */
export function limitedFetch({
  fetch: send = (input, init) => fetch(input, init),
  timeout = REQUEST_TIMEOUT,
  signals = [],
}: { fetch?: typeof fetch; timeout?: number; signals?: AbortSignal[] } = {}): typeof fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const all = init?.signal ? [...signals, init.signal] : signals;
    if (all.some((s) => s.aborted)) abort();
    all.forEach((s) => s.addEventListener('abort', abort));
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      abort();
    }, timeout);
    try {
      const response = await send(input, { ...init, signal: controller.signal });
      // Read here, so that the time limit covers the whole answer.
      const body = await response.text();
      return new Response(response.status === 204 ? null : body, {
        status: response.status,
        headers: response.headers,
      });
    } catch (e) {
      // Worded like any other lost connection, so that it is reported as one.
      throw late ? new TypeError('Network request timed out') : e;
    } finally {
      clearTimeout(timer);
      all.forEach((s) => s.removeEventListener('abort', abort));
    }
  };
}
