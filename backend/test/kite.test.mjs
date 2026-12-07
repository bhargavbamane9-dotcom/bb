import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { KiteAdapter, kiteChecksum, mapKiteStatus, fnoName } from '../src/brokers/kite.mjs';
import { nextKiteExpiry } from '../src/util.mjs';
import { mockFetch, kiteOK, kiteErr } from './helpers.mjs';

const NOW = new Date('2026-12-07T05:00:00Z'); // Monday 10:30 IST
const loggedIn = (fetchImpl) => {
  const k = new KiteAdapter({ apiKey: 'key', apiSecret: 'secret', fetchImpl, now: () => NOW });
  k.session.value = { accessToken: 'tok', expiresAt: new Date(Date.now() + 3600_000).toISOString() };
  return k;
};
const payload = (over = {}) => ({
  clientOrderID: 'TDABCDEFGHIJKLMNOPQR', market: 'IN', symbol: 'NIFTY26DECFUT', exchange: 'NFO', kind: 'future',
  side: 'buy', type: 'limit', quantity: 2, units: 130, limitPrice: 26010.5, ...over,
});

test('checksum is SHA-256 of api_key + request_token + api_secret', () => {
  const expected = createHash('sha256').update('keyREQsecret').digest('hex');
  assert.equal(kiteChecksum('key', 'REQ', 'secret'), expected);
});

test('access token expiry is the next 06:00 IST', () => {
  assert.equal(nextKiteExpiry(new Date('2026-12-07T10:00:00Z')), '2026-12-08T00:30:00.000Z');
  assert.equal(nextKiteExpiry(new Date('2026-12-07T00:00:00Z')), '2026-12-07T00:30:00.000Z');
});

test('limit order params: quantity in units, NRML for F&O, tag = client order ID', () => {
  const p = loggedIn(mockFetch({})).orderParams(payload());
  assert.equal(p.get('quantity'), '130');
  assert.equal(p.get('product'), 'NRML');
  assert.equal(p.get('order_type'), 'LIMIT');
  assert.equal(p.get('price'), '26010.5');
  assert.equal(p.get('tag'), 'TDABCDEFGHIJKLMNOPQR');
  assert.equal(p.get('validity'), 'DAY');
  assert.equal(p.get('market_protection'), null);
});

test('market stock order uses CNC and market protection, no price', () => {
  const p = loggedIn(mockFetch({})).orderParams(payload({ exchange: 'NSE', symbol: 'RELIANCE', kind: 'stock', type: 'market', limitPrice: undefined, quantity: 5, units: 5 }));
  assert.equal(p.get('product'), 'CNC');
  assert.equal(p.get('order_type'), 'MARKET');
  assert.equal(p.get('market_protection'), '-1');
  assert.equal(p.get('price'), null);
});

test('auth header and version header are sent', async () => {
  const f = mockFetch({ 'GET /orders': kiteOK([]) });
  await loggedIn(f).findOrderByClientId('X');
  assert.equal(f.calls[0].options.headers.Authorization, 'token key:tok');
  assert.equal(f.calls[0].options.headers['X-Kite-Version'], '3');
});

test('missing session fails before any network call', async () => {
  const f = mockFetch({});
  const k = new KiteAdapter({ apiKey: 'key', apiSecret: 'secret', fetchImpl: f });
  await assert.rejects(k.placeOrder(payload()), { kind: 'session' });
  assert.equal(f.calls.length, 0);
});

test('error mapping: input/margin → rejected, token → session, 5xx/network → unknown', async () => {
  const cases = [
    [kiteErr(400, 'InputException', 'bad'), 'rejected'],
    [kiteErr(400, 'MarginException', 'no money'), 'rejected'],
    [kiteErr(403, 'TokenException', 'expired'), 'session'],
    [kiteErr(503, 'NetworkException', 'oms down'), 'unknown'],
    [{ status: 502, body: '<html>bad gateway</html>' }, 'unknown'],
    [new TypeError('fetch failed'), 'unknown'],
  ];
  for (const [response, kind] of cases) {
    const k = loggedIn(mockFetch({ 'POST /orders/regular': response }));
    await assert.rejects(k.placeOrder(payload()), { kind }, `expected ${kind}`);
  }
});

test('placeOrder returns the broker status found by tag', async () => {
  const f = mockFetch({
    'POST /orders/regular': kiteOK({ order_id: '151220000000000' }),
    'GET /orders': kiteOK([
      { order_id: '1', tag: 'OTHER', status: 'COMPLETE' },
      { order_id: '151220000000000', tag: 'TDABCDEFGHIJKLMNOPQR', status: 'OPEN', filled_quantity: 0, order_timestamp: '2026-12-07 10:30:00' },
    ]),
  });
  const status = await loggedIn(f).placeOrder(payload());
  assert.equal(status.brokerOrderID, '151220000000000');
  assert.equal(status.state, 'open');
  assert.equal(status.updatedAt, '2026-12-07T05:00:00.000Z');
  assert.equal(new URLSearchParams(f.calls[0].options.body).get('tag'), 'TDABCDEFGHIJKLMNOPQR');
});

test('status mapping', () => {
  assert.equal(mapKiteStatus({ order_id: 1, status: 'COMPLETE', filled_quantity: 65, average_price: 100 }).state, 'filled');
  assert.equal(mapKiteStatus({ order_id: 1, status: 'OPEN', filled_quantity: 10 }).state, 'partiallyFilled');
  assert.equal(mapKiteStatus({ order_id: 1, status: 'REJECTED' }).state, 'rejected');
  assert.equal(mapKiteStatus({ order_id: 1, status: 'CANCELLED' }).state, 'cancelled');
  assert.equal(mapKiteStatus({ order_id: 1, status: 'VALIDATION PENDING' }).state, 'accepted');
});

test('capabilities keep only supported exchanges and order types, and label data honestly', async () => {
  const f = mockFetch({
    'GET /user/profile': kiteOK({ user_id: 'AB1234', exchanges: ['NSE', 'NFO', 'MCX', 'CDS', 'BSE'], order_types: ['MARKET', 'LIMIT', 'SL', 'SL-M'] }),
    'GET /quote/ltp': kiteErr(403, 'PermissionException', 'Insufficient permission for that call.'),
  });
  const caps = await loggedIn(f).capabilities();
  assert.deepEqual(caps.exchanges, ['NSE', 'NFO', 'BSE']);
  assert.deepEqual(caps.orderTypes, ['market', 'limit']);
  assert.deepEqual(new Set(caps.instrumentKinds), new Set(['stock', 'index', 'future', 'option']));
  assert.deepEqual(caps.marketData, {});
  assert.match(caps.marketDataDetail.stock, /market data/);
  assert.ok(caps.notes.some((n) => n.includes('MCX')));
});

const CSV = [
  'instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange',
  '256265,1001,NIFTY 50,"NIFTY 50",0,,0,0,0,EQ,INDICES,NSE',
  '738561,2885,RELIANCE,"RELIANCE INDUSTRIES",0,,0,0.1,1,EQ,NSE,NSE',
  '1,1,NIFTY26DECFUT,"NIFTY",0,2026-12-29,0,0.1,65,FUT,NFO-FUT,NFO',
  '2,2,NIFTY27JANFUT,"NIFTY",0,2027-01-26,0,0.1,65,FUT,NFO-FUT,NFO',
  '3,3,NIFTY26D0826000CE,"NIFTY",0,2026-12-08,26000,0.05,65,CE,NFO-OPT,NFO',
  '4,4,NIFTY26D0826000PE,"NIFTY",0,2026-12-08,26000,0.05,65,PE,NFO-OPT,NFO',
  '5,5,NIFTY26DEC26000CE,"NIFTY",0,2026-12-29,26000,0.05,65,CE,NFO-OPT,NFO',
  '6,6,NIFTY26DEC26000PE,"NIFTY",0,2026-12-29,26000,0.05,65,PE,NFO-OPT,NFO',
  '7,7,GOLDM26DECFUT,"GOLDM",0,2026-12-04,0,1,1,FUT,MCX-FUT,MCX',
].join('\n');

test('instrument dump: parsing, monthly flags, futures by index symbol, chain by expiry', async () => {
  const f = mockFetch({
    'GET /instruments': { status: 200, body: CSV },
    'GET /quote/ltp': kiteOK({ 'NSE:NIFTY 50': { last_price: 26020 } }),
  });
  const k = loggedIn(f);
  {
    const futures = await k.futures('NIFTY 50');
    assert.deepEqual(futures.map((i) => i.symbol), ['NIFTY26DECFUT', 'NIFTY27JANFUT']);
    assert.equal(futures[0].lotSize, 65);
    assert.equal(futures[0].underlyingID, 'NSE:NIFTY 50');
    assert.equal(futures[0].expiry, '2026-12-29T10:00:00.000Z');
    assert.equal(futures[0].settlement, 'cash');

    const chain = await k.optionChain('NIFTY', '2026-12-29T10:00:00Z');
    assert.equal(chain.rows.length, 1);
    assert.equal(chain.rows[0].call.symbol, 'NIFTY26DEC26000CE');
    assert.equal(chain.rows[0].call.isMonthlyExpiry, true);
    assert.equal(chain.expiries.length, 2);
    const weekly = await k.optionChain('NIFTY');
    assert.equal(weekly.rows[0].put.symbol, 'NIFTY26D0826000PE');
    assert.equal(weekly.rows[0].put.isMonthlyExpiry, false);

    const hits = await k.search('reliance');
    assert.equal(hits[0].id, 'NSE:RELIANCE');
    assert.equal(hits[0].kind, 'stock');
    assert.equal((await k.search('NIFTY 50'))[0].kind, 'index');
    assert.equal((await k.search('GOLDM')).length, 0, 'MCX is filtered out');
  }
  assert.equal(fnoName('NIFTY BANK'), 'BANKNIFTY');
});

test('quotes map index aliases and best bid/ask, keyed by the requested ID', async () => {
  const f = mockFetch({
    'GET /quote': kiteOK({
      'NSE:NIFTY 50': { last_price: 26050, ohlc: { close: 25990 }, timestamp: '2026-12-07 10:30:00' },
      'NSE:RELIANCE': { last_price: 1545, ohlc: { close: 1540 }, depth: { buy: [{ price: 1544.9 }], sell: [{ price: 1545.1 }] }, last_trade_time: '2026-12-07 10:29:59' },
    }),
  });
  const quotes = await loggedIn(f).quotes(['NSE:NIFTY', 'NSE:RELIANCE']);
  assert.deepEqual(f.calls[0].url.searchParams.getAll('i'), ['NSE:NIFTY 50', 'NSE:RELIANCE']);
  assert.equal(quotes[0].instrumentID, 'NSE:NIFTY');
  assert.equal(quotes[1].bid, 1544.9);
  assert.equal(quotes[1].ask, 1545.1);
  assert.equal(quotes[1].source, 'live');
});
