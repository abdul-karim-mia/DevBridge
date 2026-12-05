import { setTimeout as delay } from 'node:timers/promises';
/** Probe without a credential. HTTP 401 with the expected instance header confirms the route reaches this gateway; the deadline includes retries. */
export async function verifyEndpoint(
  endpoint: string,
  instance: string,
  signal: AbortSignal,
  report: (message: string) => void,
  timeoutMs = 60000,
) {
  const deadline = Date.now() + timeoutMs;
  const budget = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  let last = 'No response',
    attempt = 0;
  while (!budget.aborted && Date.now() < deadline) {
    attempt++;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([
          budget,
          AbortSignal.timeout(Math.max(1, Math.min(4000, deadline - Date.now()))),
        ]),
      });
      const actual = response.headers.get('x-devbridge-instance');
      last =
        'HTTP ' +
        response.status +
        (actual
          ? ' · instance ' + (actual === instance ? 'matched' : 'mismatch')
          : ' · no instance header');
      void response.body?.cancel().catch(() => {});
      report('Endpoint check ' + attempt + ': ' + last);
      if (response.status === 401 && actual === instance && !budget.aborted)
        return { healthy: true, last };
    } catch (e) {
      last =
        e instanceof Error
          ? e.name +
            (e.cause && typeof e.cause === 'object' && 'code' in e.cause
              ? ' · ' + String(e.cause.code)
              : '')
          : 'Endpoint check failed';
      report('Endpoint check ' + attempt + ': ' + last);
    }
    signal.throwIfAborted();
    if (budget.aborted) break;
    try {
      await delay(Math.min(2000, Math.max(0, deadline - Date.now())), undefined, {
        signal: budget,
      });
    } catch {
      signal.throwIfAborted();
      break;
    }
  }
  signal.throwIfAborted();
  return { healthy: false, last };
}
