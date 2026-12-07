import test from 'node:test';
import assert from 'node:assert/strict';
import { shortOptionMargin, blackScholes, normalCDF } from '../src/core/pricing.js';
import { MarketSimulator } from '../src/core/simulator.js';
import { Catalog } from '../src/core/catalog.js';
import { isMultipleOfTick, roundToTick, round } from '../src/core/decimal.js';
import { tickAt } from '../src/core/instrument.js';
import { MONDAY_ET, MONDAY_IST, catalogET } from './helpers.mjs';

function aapl(strike, right) {
  const expiry = catalogET.optionExpiries('NASDAQ:AAPL', MONDAY_ET).find((e) => e.isMonthly);
  const row = catalogET.optionChain('NASDAQ:AAPL', expiry, strike).find((r) => r.strike === strike);
  return right === 'call' ? row.call : row.put;
}

test('Reg-T margin for a naked call', () => {
  // 2 + max(20% × 280 − 20 OTM, 10% × 280) = 38 → × 100
  assert.equal(shortOptionMargin(aapl(300, 'call'), 2, 280, 1), 3800);
  // 0.5 + max(56 − 80, 28) = 28.5 → × 100 × 2
  assert.equal(shortOptionMargin(aapl(360, 'call'), 0.5, 280, 2), 5700);
});

test('Reg-T margin for a naked put', () => {
  // 1.5 + max(56 − 20, 26) = 37.5 → × 100
  assert.equal(shortOptionMargin(aapl(260, 'put'), 1.5, 280, 1), 3750);
});

test('Black–Scholes satisfies put–call parity and the normal CDF is accurate', () => {
  const s = 26000, k = 26100, t = 30 / 365, r = 0.065, v = 0.14;
  const c = blackScholes('call', s, k, t, r, v);
  const p = blackScholes('put', s, k, t, r, v);
  assert.ok(Math.abs((c - p) - (s - k * Math.exp(-r * t))) < 1e-6);
  assert.ok(Math.abs(normalCDF(0) - 0.5) < 1e-15);
  assert.ok(Math.abs(normalCDF(1.96) - 0.9750021048517795) < 1e-12);
  assert.ok(Math.abs(normalCDF(-3) - 0.0013498980316301) < 1e-13);
});

test('Simulated options track their underlying and stay on tick', () => {
  const catalog = new Catalog(MONDAY_ET);
  const sim = new MarketSimulator(catalog, MONDAY_ET, { seed: 1 });
  sim.setPrice('NASDAQ:AAPL', 280, MONDAY_ET);
  const expiry = catalog.optionExpiries('NASDAQ:AAPL', MONDAY_ET)[2];
  const chain = catalog.optionChain('NASDAQ:AAPL', expiry, 280);
  const itm = sim.quote(chain.find((r) => r.strike === 270).call, MONDAY_ET);
  const atm = sim.quote(chain.find((r) => r.strike === 280).call, MONDAY_ET);
  assert.ok(itm.last > atm.last);
  assert.ok(itm.last >= 10, 'at least intrinsic value');
  for (const row of chain) {
    for (const option of [row.call, row.put]) {
      const q = sim.quote(option, MONDAY_ET);
      assert.ok(q.bid < q.ask, `${option.symbol} ${q.bid} ${q.ask}`);
      assert.ok(isMultipleOfTick(q.bid, tickAt(option, q.bid)), `${q.bid}`);
      assert.ok(isMultipleOfTick(q.ask, tickAt(option, q.ask)), `${q.ask}`);
      assert.equal(q.source, 'simulated');
    }
  }
});

test('Futures prices include cost of carry and stay on tick', () => {
  const catalog = new Catalog(MONDAY_ET);
  const sim = new MarketSimulator(catalog, MONDAY_ET, { seed: 3 });
  const es = catalog.futures.filter((f) => f.productCode === 'ES');
  const prices = es.map((f) => sim.quote(f, MONDAY_ET).last);
  assert.equal(prices.length, 3);
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b), 'later expiries price higher with positive carry');
  assert.ok(prices.every((p) => isMultipleOfTick(p, 0.25)));
});

test('The simulator is deterministic and survives a save/restore', () => {
  const catalog = new Catalog(MONDAY_IST);
  const a = new MarketSimulator(catalog, MONDAY_IST, { seed: 99 });
  const b = new MarketSimulator(catalog, MONDAY_IST, { seed: 99 });
  for (let k = 1; k <= 50; k += 1) { a.step(MONDAY_IST + k * 1000); b.step(MONDAY_IST + k * 1000); }
  assert.deepEqual(a.snapshot(), b.snapshot());
  const saved = JSON.parse(JSON.stringify(a.snapshot()));
  const restored = new MarketSimulator(catalog, MONDAY_IST, { seed: 1, snapshot: saved });
  a.step(MONDAY_IST + 60000);
  restored.step(MONDAY_IST + 60000);
  assert.deepEqual(restored.snapshot(), a.snapshot(), 'the random sequence continues where it left off');
});

test('Decimal rounding behaves like decimal arithmetic', () => {
  assert.equal(round(1.005, 2), 1.01);
  assert.equal(round(-2.5, 0), -3);
  assert.equal(roundToTick(1530.05, 0.05, 'down'), 1530.05);
  assert.equal(roundToTick(1530.07, 0.05, 'down'), 1530.05);
  assert.equal(roundToTick(1530.07, 0.05, 'up'), 1530.1);
  assert.equal(roundToTick(6850.1, 0.25), 6850);
  assert.equal(round(0.1 + 0.2, 6), 0.3);
});
