import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AlpacaAdapter, mapAlpacaStatus, isMonthlyExpiry } from '../src/brokers/alpaca.mjs';
import { mockFetch } from './helpers.mjs';

const NOW = new Date('2026-12-07T16:00:00Z'); // Monday 11:00 ET
const adapter = (routes, opts = {}) => new AlpacaAdapter({ keyId: 'id', secretKey: 'sk', fetchImpl: mockFetch(routes), now: () => NOW, ...opts });
const payload = (over = {}) => ({
  clientOrderID: 'TDABCDEFGHIJKLMNOPQR', market: 'US', symbol: 'AAPL261211C00280000', exchange: 'OPRA', kind: 'option',
  side: 'buy', type: 'limit', quantity: 2, units: 2, limitPrice: 3.15, ...over,
});
const order = (over = {}) => ({
  id: 'b0b6dd9d-8b9b-48a9-ba46-b9d54906e415', client_order_id: 'TDABCDEFGHIJKLMNOPQR', status: 'accepted',
  filled_qty: '0', filled_avg_price: null, updated_at: '2026-12-07T16:00:01Z', ...over,
});

test('paper environment uses the paper host; keys go in headers', async () => {
  const a = adapter({ 'GET /v2/orders:by_client_order_id': { body: order() } });
  assert.equal(a.tradingBase, 'https://paper-api.alpaca.markets');
  await a.findOrderByClientId('TDABCDEFGHIJKLMNOPQR');
  const call = a.fetch.calls[0];
  assert.equal(call.url.host, 'paper-api.alpaca.markets');
  assert.equal(call.options.headers['APCA-API-KEY-ID'], 'id');
  assert.equal(call.url.searchParams.get('client_order_id'), 'TDABCDEFGHIJKLMNOPQR');
  assert.equal(new AlpacaAdapter({ keyId: 'a', secretKey: 'b', env: 'live' }).tradingBase, 'https://api.alpaca.markets');
});

test('order body: contracts as qty, day TIF, limit price as string, client_order_id', () => {
  const body = adapter({}).orderBody(payload());
  assert.deepEqual(body, {
    symbol: 'AAPL261211C00280000', qty: '2', side: 'buy', type: 'limit', time_in_force: 'day',
    client_order_id: 'TDABCDEFGHIJKLMNOPQR', limit_price: '3.15',
  });
  assert.equal(adapter({}).orderBody(payload({ type: 'market', limitPrice: undefined })).limit_price, undefined);
});

test('duplicate client_order_id returns the existing order instead of failing', async () => {
  const a = adapter({
    'POST /v2/orders': { status: 422, body: { code: 40010001, message: 'client_order_id must be unique' } },
    'GET /v2/orders:by_client_order_id': { body: order({ status: 'new' }) },
  });
  const status = await a.placeOrder(payload());
  assert.equal(status.state, 'open');
  assert.equal(status.brokerOrderID, 'b0b6dd9d-8b9b-48a9-ba46-b9d54906e415');
});

test('error mapping on orders: 403 buying power → rejected, 401 → session, 500/network → unknown', async () => {
  const cases = [
    [{ status: 403, body: { code: 40310000, message: 'insufficient buying power' } }, 'rejected'],
    [{ status: 422, body: { code: 42210000, message: 'invalid limit price' } }, 'rejected'],
    [{ status: 401, body: { message: 'unauthorized.' } }, 'session'],
    [{ status: 500, body: { message: 'internal' } }, 'unknown'],
    [new TypeError('socket hang up'), 'unknown'],
  ];
  for (const [response, kind] of cases) {
    await assert.rejects(adapter({ 'POST /v2/orders': response }).placeOrder(payload()), { kind });
  }
});

test('lookup returns null when the broker has no such order', async () => {
  const a = adapter({ 'GET /v2/orders:by_client_order_id': { status: 404, body: { message: 'order not found' } } });
  assert.equal(await a.findOrderByClientId('NOPE'), null);
});

test('status mapping', () => {
  assert.equal(mapAlpacaStatus(order({ status: 'filled', filled_qty: '2', filled_avg_price: '3.1' })).averagePrice, 3.1);
  assert.equal(mapAlpacaStatus(order({ status: 'partially_filled' })).state, 'partiallyFilled');
  assert.equal(mapAlpacaStatus(order({ status: 'canceled' })).state, 'cancelled');
  assert.equal(mapAlpacaStatus(order({ status: 'pending_new' })).state, 'accepted');
});

test('capabilities: no futures ever; options only at level 2+; data labelled by feed', async () => {
  const acct = (level) => ({ 'GET /v2/account': { body: { account_number: 'PA123', status: 'ACTIVE', options_trading_level: level } } });
  const level1 = await adapter(acct(1)).capabilities();
  assert.ok(!level1.instrumentKinds.includes('option'));
  assert.ok(!level1.exchanges.includes('OPRA'));
  assert.ok(level1.notes.some((n) => n.includes('level 1')));
  const level2 = await adapter(acct(2)).capabilities();
  assert.ok(level2.instrumentKinds.includes('option'));
  assert.ok(!level2.instrumentKinds.includes('future'));
  assert.equal(level2.marketData.stock, 'live');
  assert.match(level2.marketDataDetail.stock, /IEX/);
  assert.equal(level2.marketData.option, 'delayed');
  assert.equal(level2.environment, 'paper');
  const delayed = await adapter(acct(2), { stockFeed: 'delayed_sip' }).capabilities();
  assert.equal(delayed.marketData.stock, 'delayed');
  const blocked = await adapter({ 'GET /v2/account': { body: { status: 'ACTIVE', trading_blocked: true } } }).capabilities();
  assert.deepEqual(blocked.orderTypes, []);
});

test('quotes: stocks from IEX snapshots (live), options from indicative snapshots (delayed)', async () => {
  const a = adapter({
    'GET /v2/stocks/snapshots': {
      body: { AAPL: { latestTrade: { p: 280.1, t: '2026-12-07T16:00:00Z' }, latestQuote: { bp: 280.05, ap: 280.12, t: '2026-12-07T16:00:00.5Z' }, prevDailyBar: { c: 278 } } },
    },
    'GET /v1beta1/options/snapshots': {
      body: { snapshots: { AAPL261211C00280000: { latestQuote: { bp: 3.1, ap: 3.2, t: '2026-12-07T15:45:00Z' }, latestTrade: { p: 3.15, t: '2026-12-07T15:44:00Z' } } } },
    },
  });
  const quotes = await a.quotes(['NASDAQ:AAPL', 'OPRA:AAPL261211C00280000']);
  assert.equal(a.fetch.calls[0].url.host, 'data.alpaca.markets');
  assert.equal(a.fetch.calls[0].url.searchParams.get('feed'), 'iex');
  assert.equal(a.fetch.calls[1].url.searchParams.get('feed'), 'indicative');
  assert.deepEqual(quotes.map((q) => [q.instrumentID, q.bid, q.ask, q.source]), [
    ['NASDAQ:AAPL', 280.05, 280.12, 'live'],
    ['OPRA:AAPL261211C00280000', 3.1, 3.2, 'delayed'],
  ]);
  assert.equal(quotes[0].previousClose, 278);
});

test('option chain: expiries from a narrow probe, rows paired by strike, penny ticks, monthly flag', async () => {
  const contract = (exp, type, strike) => ({
    symbol: `AAPL${exp.slice(2).replaceAll('-', '')}${type === 'call' ? 'C' : 'P'}${String(strike * 1000).padStart(8, '0')}`,
    underlying_symbol: 'AAPL', root_symbol: 'AAPL', type, style: 'american', strike_price: String(strike), size: '100',
    expiration_date: exp, tradable: true,
  });
  const a = adapter({
    'GET /v2/stocks/snapshots': { body: { AAPL: { latestTrade: { p: 281 } } } },
    'GET /v2/assets': { body: [{ symbol: 'AAPL', name: 'Apple Inc. Common Stock', exchange: 'NASDAQ', tradable: true }] },
    'GET /v2/options/contracts': (url) => {
      const exp = url.searchParams.get('expiration_date');
      if (!exp) return { body: { option_contracts: [contract('2026-12-11', 'call', 280), contract('2026-12-18', 'call', 280)] } };
      return { body: { option_contracts: [contract(exp, 'call', 280), contract(exp, 'put', 280), contract(exp, 'call', 285), contract(exp, 'put', 285)] } };
    },
  });
  const chain = await a.optionChain('AAPL', '2026-12-18T21:00:00Z');
  assert.equal(chain.expiries.length, 2);
  assert.equal(chain.expiry, '2026-12-18T21:00:00.000Z');
  assert.deepEqual(chain.rows.map((r) => r.strike), [280, 285]);
  const call = chain.rows[0].call;
  assert.equal(call.id, 'OPRA:AAPL261218C00280000');
  assert.equal(call.multiplier, 100);
  assert.equal(call.tickSize, 0.05);
  assert.equal(call.tickSizeBelow3, 0.01);
  assert.equal(call.underlyingID, 'NASDAQ:AAPL');
  assert.equal(call.isMonthlyExpiry, true);
  const probe = a.fetch.calls.find((c) => c.key === 'GET /v2/options/contracts');
  assert.equal(probe.url.searchParams.get('strike_price_gte'), (281 * 0.97).toFixed(2));
});

test('monthly expiry: third Friday, or Thursday when that Friday is a holiday', () => {
  assert.equal(isMonthlyExpiry('2026-12-18', []), true);
  assert.equal(isMonthlyExpiry('2026-12-11', []), false);
  assert.equal(isMonthlyExpiry('2022-04-14', ['2022-04-14']), true, 'Good Friday 15 Apr 2022 was the third Friday');
  assert.equal(isMonthlyExpiry('2026-12-17', ['2026-12-17', '2026-12-18']), false);
});

test('search ranks exact ticker first and maps exchanges', async () => {
  const a = adapter({
    'GET /v2/assets': { body: [
      { symbol: 'AAPU', name: 'Direxion Daily AAPL Bull 2X Shares', exchange: 'NASDAQ', tradable: true },
      { symbol: 'AAPL', name: 'Apple Inc. Common Stock', exchange: 'NASDAQ', tradable: true },
      { symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', exchange: 'ARCA', tradable: true },
      { symbol: 'OTCX', name: 'Some OTC', exchange: 'OTC', tradable: true },
    ] },
  });
  const hits = await a.search('aap');
  assert.equal(hits[0].id, 'NASDAQ:AAPL');
  const spy = await a.search('SPY');
  assert.equal(spy[0].id, 'NYSEARCA:SPY');
  assert.equal(spy[0].kind, 'etf');
  assert.equal((await a.search('OTCX')).length, 0);
  assert.deepEqual(await a.futures('ES'), []);
});
