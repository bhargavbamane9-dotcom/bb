import test from 'node:test';
import assert from 'node:assert/strict';
import { futuresMargin } from '../src/core/pricing.js';
import { PaperTradingEngine } from '../src/core/engine.js';
import { unitsPerContract, quantityDescription, tickAt, contractDescription, displayName, sizeDescription } from '../src/core/instrument.js';
import { livePayload } from '../src/core/live.js';
import { MONDAY_IST, MONDAY_ET, catalogIST, catalogET, FixedPrices, request, sequentialIds } from './helpers.mjs';

test('NIFTY future uses lot size 65', () => {
  const fut = catalogIST.futuresFor('NSE:NIFTY')[0];
  assert.equal(fut.lotSize, 65);
  assert.equal(fut.multiplier, 1);
  assert.equal(unitsPerContract(fut), 65);
  assert.equal(fut.symbol, 'NIFTY26DECFUT');
  assert.equal(quantityDescription(fut, 2), '2 lots (130 units)');
  // 2 lots at 26,100 → notional 33,93,000; 12% margin = 4,07,160
  assert.equal(futuresMargin(fut, 26100, 2), 407160);
});

test('BANKNIFTY and stock lot sizes', () => {
  assert.equal(catalogIST.futuresFor('NSE:BANKNIFTY')[0].lotSize, 30);
  assert.equal(catalogIST.futuresFor('NSE:RELIANCE')[0].lotSize, 500);
  assert.equal(catalogIST.futuresFor('NSE:TCS')[0].lotSize, 175);
});

test('SENSEX lot size changes with the contract month', () => {
  const futures = catalogIST.futuresFor('BSE:SENSEX');
  assert.equal(futures.find((f) => f.contractMonth === 'Dec 2026').lotSize, 20);
  assert.equal(futures.find((f) => f.contractMonth === 'Jan 2027').lotSize, 25);
});

test('India option premium uses the lot size', () => {
  const expiry = catalogIST.optionExpiries('NSE:NIFTY', MONDAY_IST)[0];
  const row = catalogIST.optionChain('NSE:NIFTY', expiry, 26000).find((r) => r.strike === 26000);
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(row.call, 99.95, 100);
  prices.underlying.set('NSE:NIFTY', 26000);
  const engine = new PaperTradingEngine(undefined, { newId: sequentialIds() });
  const preview = engine.preview(request(row.call, 'buy', 'market', 2), prices.quote(row.call), prices, MONDAY_IST);
  assert.equal(preview.estimatedValue, 13000); // 100 × 2 lots × 65
  assert.equal(preview.premium, 13000);
  assert.equal(preview.units, 130);
  assert.equal(preview.requirement, 'premiumPayable');
});

test('US options have multiplier 100', () => {
  const expiry = catalogIST.optionExpiries('NASDAQ:AAPL', MONDAY_IST)[0];
  const row = catalogIST.optionChain('NASDAQ:AAPL', expiry, 280).find((r) => r.strike === 280);
  assert.equal(row.call.multiplier, 100);
  assert.equal(row.call.lotSize, 1);
  assert.equal(unitsPerContract(row.call), 100);
  assert.equal(quantityDescription(row.call, 3), '3 contracts');
  assert.equal(row.call.symbol, 'AAPL261211C00280000');
  const prices = new FixedPrices(MONDAY_ET);
  prices.set(row.call, 2.45, 2.50);
  const engine = new PaperTradingEngine(undefined, { newId: sequentialIds() });
  const preview = engine.preview(request(row.call, 'buy', 'limit', 3, 2.5), prices.quote(row.call), prices, MONDAY_ET);
  assert.equal(preview.estimatedValue, 750); // 2.50 × 3 × 100
});

test('ES, MES and CL multipliers', () => {
  const es = catalogIST.futures.find((f) => f.productCode === 'ES');
  assert.equal(es.symbol, 'ESZ6');
  assert.equal(unitsPerContract(es), 50);
  assert.equal(futuresMargin(es, 6850, 2), 50000);
  assert.equal(unitsPerContract(catalogIST.futures.find((f) => f.productCode === 'MES')), 5);
  const cl = catalogIST.futures.find((f) => f.productCode === 'CL');
  assert.equal(unitsPerContract(cl), 1000);
  assert.equal(cl.symbol, 'CLF7');
  assert.equal(sizeDescription(cl), 'Multiplier ×1000 · 1 contract = $1000 per 1.00 move (1000 barrels)');
});

test('US penny tick rule', () => {
  const expiry = catalogET.optionExpiries('NASDAQ:AAPL', MONDAY_ET)[0];
  const call = catalogET.optionChain('NASDAQ:AAPL', expiry, 280)[0].call;
  assert.equal(tickAt(call, 2.99), 0.01);
  assert.equal(tickAt(call, 3.00), 0.05);
  const spyExpiry = catalogET.optionExpiries('NYSEARCA:SPY', MONDAY_ET)[0];
  const spy = catalogET.optionChain('NYSEARCA:SPY', spyExpiry, 683)[0].call;
  assert.equal(tickAt(spy, 10), 0.01);
  assert.equal(spyExpiry.day, '2026-12-07', 'SPY lists an expiry every trading day, including today before 16:00 ET');
});

test('Contract descriptions are unambiguous', () => {
  const fut = catalogIST.futuresFor('NSE:NIFTY')[0];
  assert.equal(displayName(fut), 'NIFTY DEC 2026 FUT');
  assert.equal(contractDescription(fut),
    'NIFTY 50 futures · Dec 2026 contract · NIFTY26DECFUT · Last trading Tue 29 Dec 2026 15:30:00 IST · NSE F&O · Lot size 65 · 1 lot = 65 units · Cash-settled · INR');
  const expiry = catalogIST.optionExpiries('NSE:NIFTY', MONDAY_IST).find((e) => e.isMonthly);
  const call = catalogIST.optionChain('NSE:NIFTY', expiry, 26000).find((r) => r.strike === 26000).call;
  assert.equal(displayName(call), 'NIFTY 29 DEC 2026 26000 CE');
  assert.equal(call.symbol, 'NIFTY26DEC26000CE');
  assert.match(contractDescription(call), /^NIFTY call option \(CE\) · Strike ₹26000 · Expires Tue 29 Dec 2026 15:30:00 IST \(monthly\) · NSE F&O/);
  const weekly = catalogIST.optionChain('NSE:NIFTY', catalogIST.optionExpiries('NSE:NIFTY', MONDAY_IST)[0], 26000)[0].put;
  assert.equal(weekly.symbol, 'NIFTY26D0825500PE');
  const aaplExpiry = catalogET.optionExpiries('NASDAQ:AAPL', MONDAY_ET).find((e) => e.isMonthly);
  const put = catalogET.optionChain('NASDAQ:AAPL', aaplExpiry, 250).find((r) => r.strike === 250).put;
  assert.equal(displayName(put), 'AAPL 18 Dec 2026 $250 Put');
  assert.equal(displayName(catalogIST.futures.find((f) => f.productCode === 'ES')), 'ES Dec 2026 (ESZ6)');
});

test('Indian live payload sends units = lots × lot size', () => {
  const fut = catalogIST.futuresFor('NSE:NIFTY')[0];
  const payload = livePayload(request(fut, 'buy', 'limit', 2, 26100));
  assert.equal(payload.quantity, 2);
  assert.equal(payload.units, 130);
  assert.equal(payload.limitPrice, 26100);
  assert.equal(payload.exchange, 'NFO');
  const market = livePayload(request(fut, 'sell', 'market', 1, 26100));
  assert.equal(market.limitPrice, undefined, 'market orders carry no limit price');
});
