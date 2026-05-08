/**
 * Shared test utilities. Not a test file.
 */

export function makeScriptedFetch(script) {
  const queue = [...script];
  const calls = [];
  async function fetchImpl(url, options) {
    calls.push({ url, options });
    const next = queue.shift();
    if (!next) {
      throw new Error(`scripted fetch exhausted at call #${calls.length} (${url})`);
    }
    if (typeof next === 'function') return next({ url, options });
    if (next.throws) throw next.throws;
    const status = next.status ?? 200;
    const headers = new Map();
    if (next.headers) {
      for (const [k, v] of Object.entries(next.headers)) {
        headers.set(String(k).toLowerCase(), String(v));
      }
    }
    if (
      !headers.has('content-type') &&
      next.body !== undefined &&
      next.body !== null &&
      next.body !== ''
    ) {
      headers.set('content-type', 'application/json');
    }
    const bodyText =
      next.body == null
        ? ''
        : typeof next.body === 'string'
          ? next.body
          : JSON.stringify(next.body);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get(name) {
          return headers.get(String(name).toLowerCase()) ?? null;
        },
      },
      async text() {
        return bodyText;
      },
    };
  }
  return { fetch: fetchImpl, calls, queue };
}

export function makeFakeSleep() {
  const delays = [];
  async function sleep(ms) {
    delays.push(ms);
  }
  return { sleep, delays };
}
