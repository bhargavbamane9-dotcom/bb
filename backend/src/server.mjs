// TradeDesk backend: keeps broker secrets off the phone and talks to the brokers' official APIs.
// Zero dependencies. Run with `node src/server.mjs` (Node 20+). Put it behind HTTPS (see docs/LIVE_TRADING.md).
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BrokerError, safeEqual, loadEnv } from './util.mjs';
import { OrderLedger } from './ledger.mjs';
import { KiteAdapter } from './brokers/kite.mjs';
import { AlpacaAdapter } from './brokers/alpaca.mjs';

const ALLOWED_EXCHANGES = { IN: ['NSE', 'BSE', 'NFO', 'BFO'], US: ['NASDAQ', 'NYSE', 'NYSEARCA', 'CBOE', 'OPRA'] };
const STATUS_FOR_KIND = { rejected: 422, duplicate: 409, session: 401, permission: 403, not_found: 422, unknown: 502 };
const escapeHTML = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function validateOrderPayload(p, market) {
  const problems = [];
  if (!p || typeof p !== 'object') return ['Body must be a JSON order.'];
  if (typeof p.clientOrderID !== 'string' || !/^[A-Za-z0-9]{1,20}$/.test(p.clientOrderID)) problems.push('clientOrderID must be 1–20 letters or digits.');
  if (p.market !== market) problems.push(`market must be ${market}.`);
  if (!ALLOWED_EXCHANGES[market]?.includes(p.exchange)) problems.push(`exchange ${p.exchange} is not supported for ${market}.`);
  if (typeof p.symbol !== 'string' || !/^[A-Za-z0-9&\-_.]{1,40}$/.test(p.symbol)) problems.push('symbol is invalid.');
  if (!['stock', 'etf', 'future', 'option'].includes(p.kind)) problems.push('kind must be stock, etf, future or option.');
  if (!['buy', 'sell'].includes(p.side)) problems.push('side must be buy or sell.');
  if (!['market', 'limit'].includes(p.type)) problems.push('type must be market or limit.');
  if (!Number.isInteger(p.quantity) || p.quantity < 1 || p.quantity > 1_000_000) problems.push('quantity must be a whole number ≥ 1.');
  if (!Number.isInteger(p.units) || p.units < p.quantity) problems.push('units must be a whole number ≥ quantity.');
  if (p.type === 'limit' && !(typeof p.limitPrice === 'number' && p.limitPrice > 0)) problems.push('limit orders need a positive limitPrice.');
  return problems;
}

export function createApp({ appToken, adapters = {}, ledger, kite = null, log = () => {} }) {
  if (!appToken || appToken.length < 32) throw new Error('APP_TOKEN must be set to a random string of at least 32 characters.');

  const send = (res, status, body, headers = {}) => {
    const isText = typeof body === 'string';
    res.writeHead(status, {
      'Content-Type': isText ? 'text/html; charset=utf-8' : 'application/json',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers,
    });
    res.end(isText ? body : JSON.stringify(body));
  };
  const fail = (res, status, code, message) => send(res, status, { error: { code, message } });

  const readJSON = (req) => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(new BrokerError('rejected', 'Request body too large', 413)); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new BrokerError('rejected', 'Body is not valid JSON', 400)); }
    });
    req.on('error', reject);
  });

  async function route(req, res, url) {
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'GET' && path === '/health') {
      return send(res, 200, { ok: true, brokers: { IN: adapters.IN?.id ?? null, US: adapters.US?.id ?? null } });
    }

    // Kite login happens in Safari, so these two can't carry the app token. They only start Zerodha's own login
    // and accept the one-time request_token Zerodha sends back after the account owner signs in.
    if (req.method === 'GET' && path === '/v1/auth/kite/login') {
      if (!kite) return fail(res, 404, 'not_configured', 'Zerodha is not configured on this backend.');
      res.writeHead(302, { Location: kite.loginURL(), 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (req.method === 'GET' && path === '/v1/auth/kite/callback') {
      if (!kite) return fail(res, 404, 'not_configured', 'Zerodha is not configured on this backend.');
      const token = url.searchParams.get('request_token');
      if (url.searchParams.get('status') !== 'success' || !token || !/^[A-Za-z0-9]{1,64}$/.test(token)) {
        return send(res, 400, page('Kite login was not completed', 'Go back to TradeDesk and try "Log in to Kite" again.'));
      }
      try {
        const data = await kite.exchangeRequestToken(token);
        return send(res, 200, page('Zerodha connected', `Logged in as ${escapeHTML(data.user_id)}. The session lasts until 6:00 AM IST tomorrow. You can return to TradeDesk.`));
      } catch (err) {
        log(`kite callback failed: ${err.message}`);
        return send(res, 502, page('Kite login failed', escapeHTML(err.message)));
      }
    }

    const m = path.match(/^\/v1\/markets\/(IN|US)(\/.*)$/);
    if (!m) return fail(res, 404, 'not_found', 'Unknown route');
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ') || !safeEqual(auth.slice(7), appToken)) {
      return fail(res, 401, 'unauthorized', 'Missing or wrong app token.');
    }
    const [, market, rest] = m;
    const adapter = adapters[market];
    if (!adapter) return fail(res, 404, 'not_configured', `No broker is configured for ${market} on this backend.`);

    if (req.method === 'GET' && rest === '/capabilities') return send(res, 200, await adapter.capabilities());
    if (req.method === 'GET' && rest === '/search') {
      return send(res, 200, { instruments: await adapter.search((url.searchParams.get('q') || '').slice(0, 64)) });
    }
    if (req.method === 'GET' && rest === '/quotes') {
      const ids = (url.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 200);
      return send(res, 200, { quotes: ids.length ? await adapter.quotes(ids) : [] });
    }
    if (req.method === 'GET' && rest === '/account') return send(res, 200, await adapter.account());
    if (req.method === 'GET' && rest === '/futures') {
      return send(res, 200, { instruments: await adapter.futures(url.searchParams.get('underlying') || '') });
    }
    if (req.method === 'GET' && rest === '/options/chain') {
      const expiry = url.searchParams.get('expiry');
      return send(res, 200, await adapter.optionChain(url.searchParams.get('underlying') || '', expiry || undefined));
    }
    if (req.method === 'POST' && (rest === '/orders' || rest === '/orders/estimate')) {
      const payload = await readJSON(req);
      const problems = validateOrderPayload(payload, market);
      if (problems.length) return fail(res, 400, 'invalid_order', problems.join(' '));
      if (rest === '/orders/estimate') return send(res, 200, await adapter.estimate(payload));
      log(`order ${payload.clientOrderID} ${payload.side} ${payload.quantity} ${payload.exchange}:${payload.symbol} ${payload.type}`);
      return send(res, 200, { order: await ledger.place(adapter, payload) });
    }
    const byClient = rest.match(/^\/orders\/by-client-id\/([A-Za-z0-9]{1,20})$/);
    if (req.method === 'GET' && byClient) {
      if (ledger.isInFlight(byClient[1])) return fail(res, 409, 'in_flight', 'The order is still being sent to the broker. Check again in a few seconds.');
      const order = await adapter.findOrderByClientId(byClient[1]);
      return order ? send(res, 200, { order }) : fail(res, 404, 'not_found', 'The broker has no order with this client order ID.');
    }
    const cancel = rest.match(/^\/orders\/([A-Za-z0-9\-]{1,64})$/);
    if (req.method === 'DELETE' && cancel) return send(res, 200, { order: await adapter.cancelOrder(cancel[1]) });

    return fail(res, 404, 'not_found', 'Unknown route');
  }

  return async function handler(req, res) {
    const started = Date.now();
    const url = new URL(req.url, 'http://localhost');
    try {
      await route(req, res, url);
    } catch (err) {
      if (err instanceof BrokerError) {
        const status = err.status === 400 || err.status === 413 ? err.status : STATUS_FOR_KIND[err.kind] || 502;
        const code = err.kind === 'unknown' ? 'outcome_unknown' : err.kind;
        fail(res, status, code, err.message);
      } else {
        log(`internal error: ${err.stack || err}`);
        fail(res, 500, 'internal', 'Internal error in the TradeDesk backend.');
      }
    } finally {
      log(`${req.method} ${url.pathname} → ${res.statusCode} in ${Date.now() - started} ms`);
    }
  };
}

function page(title, message) {
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHTML(title)}</title>
<body style="font-family:-apple-system,system-ui,sans-serif;padding:2rem;max-width:32rem;margin:auto"><h1>${escapeHTML(title)}</h1><p>${message}</p></body>`;
}

export function buildFromEnv(env, dataDir) {
  const adapters = {};
  let kite = null;
  if (env.KITE_API_KEY && env.KITE_API_SECRET) {
    kite = new KiteAdapter({
      apiKey: env.KITE_API_KEY, apiSecret: env.KITE_API_SECRET, productEquity: env.KITE_PRODUCT_EQUITY || 'CNC',
      productFno: env.KITE_PRODUCT_FNO || 'NRML', marketProtection: env.KITE_MARKET_PROTECTION || '-1',
      sessionFile: join(dataDir, 'kite-session.json'),
    });
    adapters.IN = kite;
  }
  if (env.ALPACA_KEY_ID && env.ALPACA_SECRET_KEY) {
    adapters.US = new AlpacaAdapter({
      keyId: env.ALPACA_KEY_ID, secretKey: env.ALPACA_SECRET_KEY, env: env.ALPACA_ENV || 'paper',
      stockFeed: env.ALPACA_STOCK_FEED || 'iex', optionsFeed: env.ALPACA_OPTIONS_FEED || 'indicative',
    });
  }
  return { adapters, kite, ledger: new OrderLedger(join(dataDir, 'ledger.json')) };
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const env = { ...loadEnv(join(root, '.env')), ...process.env };
  const { adapters, kite, ledger } = buildFromEnv(env, join(root, 'data'));
  const log = (line) => console.log(`${new Date().toISOString()} ${line}`);
  let handler;
  try {
    handler = createApp({ appToken: env.APP_TOKEN, adapters, ledger, kite, log });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  const port = Number(env.PORT || 8787);
  const host = env.HOST || '127.0.0.1';
  createServer(handler).listen(port, host, () => {
    log(`TradeDesk backend on http://${host}:${port}  India: ${adapters.IN?.id ?? 'not configured'}  US: ${adapters.US ? `alpaca (${adapters.US.env})` : 'not configured'}`);
    if (kite) log(`Kite redirect URL to register: ${(env.PUBLIC_URL || 'https://YOUR-DOMAIN').replace(/\/$/, '')}/v1/auth/kite/callback`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
