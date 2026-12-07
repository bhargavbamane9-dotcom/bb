import test from 'node:test';
import assert from 'node:assert/strict';
import { executionPrice } from '../src/core/fills.js';
import { PaperTradingEngine } from '../src/core/engine.js';
import { SeededRandom } from '../src/core/random.js';
import { round } from '../src/core/decimal.js';
import { dayAt } from '../src/core/time.js';
import { MONDAY_IST, FixedPrices, request, stock, sequentialIds } from './helpers.mjs';

const newEngine = (options = {}) => new PaperTradingEngine(undefined, { newId: sequentialIds(), ...options });

test('A buy limit never fills above its limit, and always fills when ask ≤ limit (20,000 random cases)', () => {
  const rng = new SeededRandom(7);
  for (let k = 0; k < 20000; k += 1) {
    const mid = round(100 + rng.nextGaussian() * 5, 2);
    const spread = round(rng.nextUnit() * 0.5, 2);
    const limit = round(100 + rng.nextGaussian() * 5, 2);
    const bid = round(mid - spread, 2), ask = round(mid + spread, 2);
    const fill = executionPrice('buy', 'limit', limit, bid, ask);
    if (fill !== null) {
      assert.ok(fill <= limit, `${fill} > ${limit}`);
      assert.equal(fill, ask, 'Buy limit fills at the ask');
    } else {
      assert.ok(ask > limit, `should have filled: ask ${ask} limit ${limit}`);
    }
  }
});

test('A sell limit never fills below its limit (20,000 random cases)', () => {
  const rng = new SeededRandom(11);
  for (let k = 0; k < 20000; k += 1) {
    const mid = round(100 + rng.nextGaussian() * 5, 2);
    const spread = round(rng.nextUnit() * 0.5, 2);
    const limit = round(100 + rng.nextGaussian() * 5, 2);
    const bid = round(mid - spread, 2), ask = round(mid + spread, 2);
    const fill = executionPrice('sell', 'limit', limit, bid, ask);
    if (fill !== null) assert.ok(fill >= limit);
    else assert.ok(bid < limit);
  }
});

test('Market orders cross the spread; marketable limits get the better price', () => {
  assert.equal(executionPrice('buy', 'market', null, 99, 101), 101);
  assert.equal(executionPrice('sell', 'market', null, 99, 101), 99);
  assert.equal(executionPrice('buy', 'market', null, 0, 0), null);
  assert.equal(executionPrice('buy', 'limit', 105, 99, 101), 101);
  assert.equal(executionPrice('sell', 'limit', 95, 99, 101), 99);
});

test('A resting buy limit fills only when the ask reaches the limit', () => {
  const reliance = stock();
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(reliance, 1545, 1545.30);
  const order = engine.submit(request(reliance, 'buy', 'limit', 10, 1540), prices.quote(reliance), prices, MONDAY_IST);
  assert.equal(order.status, 'pending');
  assert.equal(order.reservedFunds, 15400, 'Limit price × quantity is reserved');
  assert.equal(engine.available('INR', prices), 984600);
  prices.set(reliance, 1540, 1540.05);
  assert.equal(engine.process(prices, MONDAY_IST).length, 0, 'ask 1540.05 is still above the limit');
  prices.set(reliance, 1538.50, 1538.80);
  const trades = engine.process(prices, MONDAY_IST);
  assert.equal(trades.length, 1);
  assert.equal(trades[0].price, 1538.80, 'fills at the ask, below the limit');
  assert.equal(engine.state.orders[0].status, 'filled');
  assert.equal(engine.state.orders[0].reservedFunds, 0);
  assert.equal(engine.state.INR.cash, 984612);
});

test('A resting sell limit fills only when the bid reaches the limit', () => {
  const reliance = stock();
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(reliance, 1500, 1500.10);
  engine.submit(request(reliance, 'buy', 'market', 10), prices.quote(reliance), prices, MONDAY_IST);
  const order = engine.submit(request(reliance, 'sell', 'limit', 10, 1560), prices.quote(reliance), prices, MONDAY_IST);
  assert.equal(order.status, 'pending');
  prices.set(reliance, 1559.95, 1560.25);
  assert.equal(engine.process(prices, MONDAY_IST).length, 0);
  prices.set(reliance, 1561, 1561.30);
  const trades = engine.process(prices, MONDAY_IST);
  assert.equal(trades[0].price, 1561);
  assert.equal(trades[0].realizedPnL, 609); // (1561 − 1500.10) × 10
});

test('A limit price must be on the tick', () => {
  const reliance = stock();
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(reliance, 1500, 1500.10);
  assert.throws(() => engine.submit(request(reliance, 'buy', 'limit', 1, 1500.03), prices.quote(reliance), prices, MONDAY_IST),
    (e) => e.code === 'invalidLimitPrice' && /0\.05/.test(e.message));
  assert.doesNotThrow(() => engine.submit(request(reliance, 'buy', 'limit', 1, 1500.05), prices.quote(reliance), prices, MONDAY_IST));
});

test('Cancel releases reserved funds', () => {
  const reliance = stock();
  const engine = newEngine();
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(reliance, 1545, 1545.30);
  const order = engine.submit(request(reliance, 'buy', 'limit', 10, 1500), prices.quote(reliance), prices, MONDAY_IST);
  assert.equal(engine.reserved('INR'), 15000);
  engine.cancel(order.id, MONDAY_IST);
  assert.equal(engine.reserved('INR'), 0);
  assert.equal(engine.state.orders[0].status, 'cancelled');
  assert.throws(() => engine.cancel(order.id, MONDAY_IST), (e) => e.code === 'orderNotOpen');
});

test('With practice mode off, orders wait for market hours', () => {
  const reliance = stock();
  const engine = newEngine({ practiceOutsideMarketHours: false });
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(reliance, 1500, 1500.10);
  const evening = dayAt('2026-12-07', 18, 0, 'Asia/Kolkata');
  const order = engine.submit(request(reliance, 'buy', 'market', 1), prices.quote(reliance), prices, evening);
  assert.equal(order.status, 'pending');
  assert.equal(order.statusMessage, 'Waiting for NSE to open');
  assert.equal(engine.process(prices, evening).length, 0);
  const nextMorning = dayAt('2026-12-08', 9, 20, 'Asia/Kolkata');
  assert.equal(engine.process(prices, nextMorning).length, 1);
});
