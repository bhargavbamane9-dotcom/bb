/** A scripted fetch: each route is matched by "METHOD path" (path without query) and returns a Response. */
export function mockFetch(routes) {
  const calls = [];
  const impl = async (url, options = {}) => {
    const u = new URL(url);
    const key = `${options.method || 'GET'} ${u.pathname}`;
    calls.push({ key, url: u, options });
    const handler = routes[key];
    if (!handler) throw new Error(`unmocked ${key}`);
    const out = typeof handler === 'function' ? await handler(u, options, calls) : handler;
    if (out instanceof Error) throw out;
    const { status = 200, body = {} } = out;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  impl.calls = calls;
  return impl;
}

export const kiteOK = (data) => ({ status: 200, body: { status: 'success', data } });
export const kiteErr = (status, error_type, message) => ({ status, body: { status: 'error', error_type, message } });
