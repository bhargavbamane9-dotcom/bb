import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function tempDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tradedesk-e2e-'));
}

/**
 * Starts TradeDesk. Uses the installed/packaged executable when TRADEDESK_EXE is set (Windows CI tests the real
 * installed app); otherwise runs the project with Electron.
 */
export async function launch(dataDir) {
  const env = { ...process.env, TRADEDESK_USER_DATA: dataDir, TRADEDESK_TEST: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const options = process.env.TRADEDESK_EXE
    ? { executablePath: process.env.TRADEDESK_EXE, args: process.platform === 'linux' ? ['--no-sandbox'] : [], env }
    : { args: [appDir, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], cwd: appDir, env };
  const app = await electron.launch({ ...options, timeout: 60000 });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForSelector('body[data-ready="true"]', { timeout: 30000 });
  return { app, page, errors };
}

export const tid = (id) => `[data-testid="${id}"]`;

export async function screenshot(page, name) {
  const dir = process.env.TRADEDESK_SCREENSHOTS;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

/**
 * A fake TradeDesk backend (the real one is backend/ in this repository) for one market. It accepts the first order
 * and then drops the connection before replying: the case where the app must ask before retrying.
 */
export async function fakeBackend({ token, dropFirstOrderReply = true }) {
  const orders = new Map();
  const log = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://x');
    log.push({ method: req.method, path: url.pathname, auth: req.headers.authorization });
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: { code: 'unauthorized', message: 'Bad app token' } });
    const p = url.pathname;
    if (p === '/v1/markets/IN/capabilities') {
      return send(200, {
        broker: 'zerodha', market: 'IN', environment: 'live', accountLabel: 'AB1234', exchanges: ['NSE', 'NFO'],
        instrumentKinds: ['stock', 'future', 'option'], orderTypes: ['market', 'limit'],
        marketData: { stock: 'live', future: 'live', option: 'live' }, marketDataDetail: {}, notes: [],
      });
    }
    if (p === '/v1/markets/IN/quotes') {
      const symbols = (url.searchParams.get('symbols') ?? '').split(',').filter(Boolean);
      return send(200, { quotes: symbols.map((id) => ({ instrumentID: id, last: 1500, bid: 1499.95, ask: 1500.05, previousClose: 1490, timestamp: new Date().toISOString(), source: 'live' })) });
    }
    if (p === '/v1/markets/IN/futures') return send(200, { instruments: [] });
    if (p === '/v1/markets/IN/options/chain') return send(200, { underlying: url.searchParams.get('underlying'), expiries: [], rows: [] });
    if (p === '/v1/markets/IN/orders/estimate') return send(200, { value: 15000.5, margin: 15000.5, charges: 15.2, availableFunds: 250000, source: 'broker' });
    if (p === '/v1/markets/IN/account') return send(200, { currency: 'INR', cash: 250000, buyingPower: 250000, equity: 260000, positions: [], asOf: new Date().toISOString() });
    if (p === '/v1/markets/IN/orders' && req.method === 'POST') {
      const order = JSON.parse(body);
      const status = { brokerOrderID: `KITE${orders.size + 1}`, clientOrderID: order.clientOrderID, state: 'open', filledQuantity: 0, payload: order };
      orders.set(order.clientOrderID, status);
      if (dropFirstOrderReply && orders.size === 1) { req.socket.destroy(); return undefined; }
      return send(200, { order: status });
    }
    const lookup = p.match(/^\/v1\/markets\/IN\/orders\/by-client-id\/(.+)$/);
    if (lookup) {
      const found = orders.get(decodeURIComponent(lookup[1]));
      return found ? send(200, { order: found }) : send(404, { error: { code: 'not_found', message: 'No such order' } });
    }
    return send(404, { error: { code: 'not_found', message: 'Not found' } });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, orders, log, close: () => new Promise((r) => server.close(r)) };
}
