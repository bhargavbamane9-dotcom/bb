import test from 'node:test';
import assert from 'node:assert/strict';
import { PaperTradingEngine } from '../src/core/engine.js';
import { MarketSimulator, simulatorPrices } from '../src/core/simulator.js';
import { Catalog } from '../src/core/catalog.js';
import { buildState, decodeState, defaultSettings } from '../src/core/state.js';
import { request, sequentialIds, MONDAY_IST, MONDAY_ET } from './helpers.mjs';
import * as Format from '../src/core/format.js';

function launch(saved, now, seed = 7) {
  const catalog = new Catalog(now);
  const state = decodeState(saved);
  const simulator = new MarketSimulator(catalog, now, { seed, snapshot: state?.simulator, settings: state?.settings.simulation });
  const engine = new PaperTradingEngine(state?.paper, { newId: sequentialIds() });
  return { catalog, simulator, engine, state };
}

function save(app, now) {
  return JSON.stringify(buildState({ paper: app.engine.state, watchlist: [], simulator: app.simulator.snapshot(), settings: defaultSettings(), now }));
}

test('Stock limit-order journey survives a relaunch', () => {
  let now = MONDAY_IST;
  const app = launch(null, now);
  const reliance = app.catalog.instrument('NSE:RELIANCE');
  const quote = app.simulator.quote(reliance, now);
  const limit = Math.round((quote.bid * 0.99) / 0.05) * 0.05;
  const order = app.engine.submit(request(reliance, 'buy', 'limit', 10, Number(limit.toFixed(2))), quote, simulatorPrices(app.simulator, now), now);
  assert.equal(order.status, 'pending');

  // Relaunch with the order still open.
  const relaunched = launch(save(app, now), now);
  assert.equal(relaunched.engine.openOrders.length, 1);
  assert.equal(relaunched.engine.openOrders[0].clientOrderID, order.clientOrderID);
  assert.equal(relaunched.engine.reserved('INR'), order.reservedFunds);

  // Practice control: push the price down until the order fills.
  for (let k = 0; k < 5 && relaunched.engine.openOrders.length; k += 1) {
    relaunched.simulator.nudge('NSE:RELIANCE', -1, now);
    now += 1000;
    relaunched.engine.process(simulatorPrices(relaunched.simulator, now), now);
  }
  assert.equal(relaunched.engine.openOrders.length, 0, 'filled');
  const filled = relaunched.engine.state.orders[0];
  assert.ok(filled.fillPrice <= filled.limitPrice, 'never above the limit');
  assert.equal(relaunched.engine.position('NSE:RELIANCE').quantity, 10);

  const third = launch(save(relaunched, now), now);
  assert.equal(third.engine.position('NSE:RELIANCE').quantity, 10);
  assert.equal(third.engine.state.INR.cash, relaunched.engine.state.INR.cash);
  assert.equal(third.simulator.underlyings.get('NSE:RELIANCE').price, relaunched.simulator.underlyings.get('NSE:RELIANCE').price);
});

test('Derivative journeys in both markets', () => {
  const now = MONDAY_ET;
  const app = launch(null, now, 11);
  const prices = simulatorPrices(app.simulator, now);
  // NIFTY future, 1 lot.
  const nifty = app.catalog.futuresFor('NSE:NIFTY')[0];
  const fq = app.simulator.quote(nifty, now);
  const preview = app.engine.preview(request(nifty, 'buy', 'market', 1), fq, prices, now);
  assert.equal(preview.units, 65);
  assert.equal(preview.requirement, 'margin');
  app.engine.submit(request(nifty, 'buy', 'market', 1), fq, prices, now);
  // AAPL call, 2 contracts.
  const expiry = app.catalog.optionExpiries('NASDAQ:AAPL', now)[0];
  const spot = app.simulator.quote(app.catalog.instrument('NASDAQ:AAPL'), now).last;
  const call = app.catalog.optionChain('NASDAQ:AAPL', expiry, spot)[10].call;
  const cq = app.simulator.quote(call, now);
  app.engine.submit(request(call, 'buy', 'market', 2), cq, prices, now);
  assert.equal(app.engine.state.USD.cash, Number((100000 - cq.ask * 200).toFixed(6)));
  // ES short.
  const es = app.catalog.futures.find((f) => f.productCode === 'ES');
  app.engine.submit(request(es, 'sell', 'market', 1), app.simulator.quote(es, now), prices, now);
  assert.equal(app.engine.state.positions.length, 3);
  const usd = app.engine.summary('USD', prices);
  assert.equal(usd.blockedMargin, 25000);
  assert.ok(usd.available < usd.cash);
});

test('Saved state is exact after a JSON round trip, and garbage starts fresh', () => {
  const app = launch(null, MONDAY_IST);
  const reliance = app.catalog.instrument('NSE:RELIANCE');
  const now = MONDAY_IST;
  app.engine.submit(request(reliance, 'buy', 'market', 3), app.simulator.quote(reliance, now), simulatorPrices(app.simulator, now), now);
  const text = save(app, now);
  const decoded = decodeState(text);
  assert.deepEqual(decoded.paper, app.engine.state);
  assert.equal(decodeState('{not json'), null);
  assert.equal(decodeState(JSON.stringify({ schemaVersion: 99 })), null);
  const broken = decodeState(JSON.stringify({ schemaVersion: 1, paper: { INR: 5 } }));
  assert.equal(broken.paper.INR.cash, 1000000, 'unreadable balances fall back to a fresh account');
});

test('Formatting matches the iPhone app', () => {
  assert.equal(Format.money(1000000, 'INR'), '₹10,00,000.00');
  assert.equal(Format.money(1693250, 'INR'), '₹16,93,250.00');
  assert.equal(Format.money(-12.3, 'USD'), '-$12.30');
  assert.equal(Format.signedMoney(1250, 'INR'), '+₹1,250.00');
  assert.equal(Format.signedMoney(-32.1, 'USD'), '-$32.10');
  assert.equal(Format.price(26050.1, 0.1), '26,050.10');
  assert.equal(Format.price(2.5, 0.01), '2.50');
  assert.equal(Format.percent(0.8234), '+0.82%');
  assert.equal(Format.strike(252.5), '252.5');
  assert.equal(Format.strike(26000), '26000');
  assert.equal(Format.weekdayDay(Date.parse('2026-12-29T10:00:00Z'), 'Asia/Kolkata'), 'Tue 29 Dec 2026');
  assert.equal(Format.time(Date.parse('2026-12-29T10:00:00Z'), 'Asia/Kolkata'), '15:30:00 IST');
  assert.equal(Format.timestamp(Date.parse('2026-12-06T19:33:39Z'), 'Asia/Kolkata'), '7 Dec 01:03:39 IST');
});
