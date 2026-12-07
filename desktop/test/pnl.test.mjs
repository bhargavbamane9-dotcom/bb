import test from 'node:test';
import assert from 'node:assert/strict';
import { PaperTradingEngine } from '../src/core/engine.js';
import { futuresMargin } from '../src/core/pricing.js';
import { MONDAY_IST, MONDAY_ET, catalogIST, catalogET, FixedPrices, request, stock, sequentialIds } from './helpers.mjs';

const newEngine = () => new PaperTradingEngine(undefined, { newId: sequentialIds() });

test('Stock round trip: average price, partial close, realised P&L and cash', () => {
  const reliance = stock();
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(reliance, 1499.90, 1500);
  engine.submit(request(reliance, 'buy', 'market', 10), prices.quote(reliance), prices, MONDAY_IST);
  prices.set(reliance, 1510, 1510.10);
  engine.submit(request(reliance, 'buy', 'market', 10), prices.quote(reliance), prices, MONDAY_IST);
  const pos = engine.position(reliance.id);
  assert.equal(pos.quantity, 20);
  assert.equal(pos.averagePrice, 1505.05);
  prices.set(reliance, 1520, 1520.10, 1520);
  assert.equal(engine.summary('INR', prices).unrealizedPnL, 299); // (1520 − 1505.05) × 20
  engine.submit(request(reliance, 'sell', 'market', 15), prices.quote(reliance), prices, MONDAY_IST);
  assert.equal(engine.state.trades.at(-1).realizedPnL, 224.25); // (1520 − 1505.05) × 15
  assert.equal(engine.position(reliance.id).quantity, 5);
  assert.equal(engine.position(reliance.id).averagePrice, 1505.05, 'Partial close keeps cost basis');
  assert.equal(engine.state.INR.cash, 992699); // 1,000,000 − 15,000 − 15,101 + 22,800
  assert.equal(engine.state.INR.realizedPnL, 224.25);
});

test('Cannot short-sell stock', () => {
  const reliance = stock();
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(reliance, 1500, 1500.10);
  assert.throws(() => engine.submit(request(reliance, 'sell', 'market', 1), prices.quote(reliance), prices, MONDAY_IST),
    (e) => e.code === 'insufficientHoldings' && e.available === 0);
});

test('NIFTY future: long P&L uses the lot size; margin is blocked, not spent', () => {
  const fut = catalogIST.futuresFor('NSE:NIFTY')[0];
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(fut, 26099.90, 26100);
  engine.submit(request(fut, 'buy', 'market', 2), prices.quote(fut), prices, MONDAY_IST);
  assert.equal(engine.state.INR.cash, 1000000);
  assert.equal(engine.blockedMargin('INR', prices), futuresMargin(fut, prices.quote(fut).last, 2));
  prices.set(fut, 26200, 26200.10, 26200);
  const summary = engine.summary('INR', prices);
  assert.equal(summary.unrealizedPnL, 13000); // (26,200 − 26,100) × 2 × 65
  assert.equal(summary.equity, 1013000);
  engine.submit(request(fut, 'sell', 'market', 2), prices.quote(fut), prices, MONDAY_IST);
  assert.equal(engine.state.trades.at(-1).realizedPnL, 13000);
  assert.equal(engine.state.INR.cash, 1013000);
  assert.equal(engine.position(fut.id), null);
  assert.equal(engine.blockedMargin('INR', prices), 0);
});

test('ES short P&L uses multiplier 50 and stays in the USD account', () => {
  const es = catalogET.futures.find((f) => f.productCode === 'ES');
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_ET);
  prices.set(es, 6850, 6850.25);
  engine.submit(request(es, 'sell', 'market', 1), prices.quote(es), prices, MONDAY_ET);
  assert.equal(engine.position(es.id).quantity, -1);
  prices.set(es, 6820, 6820.25);
  engine.submit(request(es, 'buy', 'market', 1), prices.quote(es), prices, MONDAY_ET);
  assert.equal(engine.state.trades.at(-1).realizedPnL, 1487.5); // (6850 − 6820.25) × 50
  assert.equal(engine.state.USD.cash, 101487.5);
  assert.equal(engine.state.INR.cash, 1000000, 'INR account untouched by US trades');
});

test('Flipping a futures position realises the closed part and opens the rest at the fill price', () => {
  const mes = catalogET.futures.find((f) => f.productCode === 'MES');
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_ET);
  prices.set(mes, 6850, 6850);
  engine.submit(request(mes, 'buy', 'market', 2), prices.quote(mes), prices, MONDAY_ET);
  prices.set(mes, 6860, 6860);
  engine.submit(request(mes, 'sell', 'market', 5), prices.quote(mes), prices, MONDAY_ET);
  assert.equal(engine.state.trades.at(-1).realizedPnL, 100); // 10 points × 2 × $5
  assert.equal(engine.position(mes.id).quantity, -3);
  assert.equal(engine.position(mes.id).averagePrice, 6860);
});

test('Long option: premium paid and P&L × 100', () => {
  const expiry = catalogET.optionExpiries('NASDAQ:AAPL', MONDAY_ET)[0];
  const call = catalogET.optionChain('NASDAQ:AAPL', expiry, 280).find((r) => r.strike === 280).call;
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_ET);
  prices.set(call, 3.40, 3.50);
  engine.submit(request(call, 'buy', 'market', 2), prices.quote(call), prices, MONDAY_ET);
  assert.equal(engine.state.USD.cash, 99300);
  prices.set(call, 4.10, 4.20, 4.15);
  assert.equal(engine.summary('USD', prices).unrealizedPnL, 130);
  engine.submit(request(call, 'sell', 'market', 2), prices.quote(call), prices, MONDAY_ET);
  assert.equal(engine.state.trades.at(-1).realizedPnL, 120);
  assert.equal(engine.state.USD.cash, 100120);
});

test('Short option: premium received, margin blocked, P&L', () => {
  const expiry = catalogIST.optionExpiries('NSE:NIFTY', MONDAY_IST).find((e) => e.isMonthly);
  const call = catalogIST.optionChain('NSE:NIFTY', expiry, 26000).find((r) => r.strike === 26500).call;
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(call, 100, 100.50);
  prices.underlying.set('NSE:NIFTY', 26000);
  engine.submit(request(call, 'sell', 'market', 1), prices.quote(call), prices, MONDAY_IST);
  assert.equal(engine.state.INR.cash, 1006500);
  assert.equal(engine.blockedMargin('INR', prices), 202800); // 26,000 × 65 × 12%
  prices.set(call, 79.50, 80, 80);
  const summary = engine.summary('INR', prices);
  assert.equal(summary.unrealizedPnL, 1300);
  assert.equal(summary.equity, 1001300);
});

test('Expiry settles options at intrinsic value', () => {
  const expiry = catalogIST.optionExpiries('NSE:NIFTY', MONDAY_IST)[0];
  const row = catalogIST.optionChain('NSE:NIFTY', expiry, 26000).find((r) => r.strike === 26000);
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_IST);
  prices.underlying.set('NSE:NIFTY', 26000);
  prices.set(row.call, 120, 120);
  prices.set(row.put, 110, 110);
  engine.submit(request(row.call, 'buy', 'market', 1), prices.quote(row.call), prices, MONDAY_IST);
  engine.submit(request(row.put, 'buy', 'market', 1), prices.quote(row.put), prices, MONDAY_IST);
  prices.underlying.set('NSE:NIFTY', 26150);
  const trades = engine.settleExpired(prices, expiry.date + 60000);
  assert.equal(trades.length, 2);
  assert.equal(trades.find((t) => t.instrument.id === row.call.id).price, 150);
  assert.equal(trades.find((t) => t.instrument.id === row.put.id).price, 0);
  assert.equal(engine.state.positions.length, 0);
  assert.equal(engine.state.INR.realizedPnL, -5200); // paid 230 × 65, received 150 × 65
  assert.equal(engine.state.INR.cash, 994800);
});

test('Insufficient funds is rejected up front', () => {
  const fut = catalogIST.futuresFor('NSE:BANKNIFTY')[0];
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(fut, 59400, 59400.20);
  assert.throws(() => engine.submit(request(fut, 'buy', 'market', 5), prices.quote(fut), prices, MONDAY_IST),
    (e) => e.code === 'insufficientFunds');
  assert.equal(engine.state.orders.length, 0);
});
