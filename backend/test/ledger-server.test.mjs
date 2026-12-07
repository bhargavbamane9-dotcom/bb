import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { OrderLedger } from '../src/ledger.mjs';
import { createApp, validateOrderPayload } from '../src/server.mjs';
import { BrokerError } from '../src/util.mjs';

const TOKEN = 'x'.repeat(40);
const tmp = () => join(mkdtempSync(join(tmpdir(), 'tradedesk-')), 'ledger.json');
const payload = (over = {}) => ({
  clientOrderID: 'TD000000000000000001', market: 'US', symbol: 'AAPL', exchange: 'NASDAQ', kind: 'stock',
  side: 'buy', type: 'limit', quantity: 10, units: 10, limitPrice: 279.5, ...over,
});

/** A fake broker that can drop the connection before or after accepting, or be slow. */
class FakeBroker {
  constructor() { this.orders = new Map(); this.placeCalls = 0; this.mode = 'ok'; this.lookupFails = false; this.delayMs = 0; }
  async findOrderByClientId(id) {
    if (this.lookupFails) throw new BrokerError('unknown', 'broker unreachable');
    return this.orders.get(id) || null;
  }
  async placeOrder(p) {
    this.placeCalls += 1;
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.mode === 'dropBeforeAccept') throw new BrokerError('unknown', 'connection reset');
    if (this.mode === 'reject') throw new BrokerError('rejected', 'insufficient buying power');
    const status = { brokerOrderID: `B${this.placeCalls}`, clientOrderID: p.clientOrderID, state: 'open', filledQuantity: 0 };
    this.orders.set(p.clientOrderID, status);
    if (this.mode === 'dropAfterAccept') throw new BrokerError('unknown', 'timeout after send');
    return status;
  }
}

test('ledger: two simultaneous sends of one ID reach the broker once', async () => {
  const broker = new FakeBroker();
  broker.delayMs = 30;
  const ledger = new OrderLedger(tmp());
  const results = await Promise.allSettled([ledger.place(broker, payload()), ledger.place(broker, payload())]);
  assert.equal(broker.placeCalls, 1);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.kind, 'duplicate');
});

test('ledger: resending a placed order returns it without placing again', async () => {
  const broker = new FakeBroker();
  const ledger = new OrderLedger(tmp());
  const first = await ledger.place(broker, payload());
  const again = await ledger.place(broker, payload());
  assert.equal(broker.placeCalls, 1);
  assert.equal(again.brokerOrderID, first.brokerOrderID);
});

test('ledger: dropped after the broker accepted → retry finds the order, no second order', async () => {
  let clock = 0;
  const broker = new FakeBroker();
  broker.mode = 'dropAfterAccept';
  const ledger = new OrderLedger(tmp(), { now: () => clock });
  await assert.rejects(ledger.place(broker, payload()), { kind: 'unknown' });
  broker.mode = 'ok';
  await assert.rejects(ledger.place(broker, payload()), { kind: 'duplicate' }, 'too soon: still confirming');
  clock += 5000;
  const status = await ledger.place(broker, payload());
  assert.equal(status.brokerOrderID, 'B1');
  assert.equal(broker.placeCalls, 1);
});

test('ledger: dropped before the broker accepted → retry places exactly one order', async () => {
  let clock = 0;
  const broker = new FakeBroker();
  broker.mode = 'dropBeforeAccept';
  const ledger = new OrderLedger(tmp(), { now: () => clock });
  await assert.rejects(ledger.place(broker, payload()), { kind: 'unknown' });
  broker.mode = 'ok';
  clock += 5000;
  await ledger.place(broker, payload());
  assert.equal(broker.placeCalls, 2);
  assert.equal(broker.orders.size, 1);
});

test('ledger: if the broker cannot be asked, nothing is sent', async () => {
  const broker = new FakeBroker();
  broker.lookupFails = true;
  const ledger = new OrderLedger(tmp());
  await assert.rejects(ledger.place(broker, payload()), { kind: 'unknown' });
  assert.equal(broker.placeCalls, 0);
});

test('ledger: same ID with different details is refused', async () => {
  const broker = new FakeBroker();
  const ledger = new OrderLedger(tmp());
  await ledger.place(broker, payload());
  await assert.rejects(ledger.place(broker, payload({ quantity: 20, units: 20 })), { kind: 'rejected' });
  assert.equal(broker.placeCalls, 1);
});

test('ledger: a crash mid-send is treated as unknown after restart', async () => {
  const path = tmp();
  writeFileSync(path, JSON.stringify({ orders: { TD000000000000000001: { fingerprint: OrderLedger.fingerprint(payload()), state: 'submitting', attemptedAt: new Date(0).toISOString() } } }));
  const broker = new FakeBroker();
  broker.orders.set('TD000000000000000001', { brokerOrderID: 'EARLIER', clientOrderID: 'TD000000000000000001', state: 'open', filledQuantity: 0 });
  const ledger = new OrderLedger(path);
  assert.equal(ledger.get('TD000000000000000001').state, 'unknown');
  const status = await ledger.place(broker, payload());
  assert.equal(status.brokerOrderID, 'EARLIER');
  assert.equal(broker.placeCalls, 0);
});

test('ledger: definite rejection is remembered and not resent', async () => {
  const broker = new FakeBroker();
  broker.mode = 'reject';
  const ledger = new OrderLedger(tmp());
  await assert.rejects(ledger.place(broker, payload()), { kind: 'rejected' });
  await assert.rejects(ledger.place(broker, payload()), { kind: 'rejected' });
  assert.equal(broker.placeCalls, 1);
});

test('payload validation', () => {
  assert.deepEqual(validateOrderPayload(payload(), 'US'), []);
  assert.ok(validateOrderPayload(payload({ clientOrderID: 'has space' }), 'US').length);
  assert.ok(validateOrderPayload(payload({ clientOrderID: 'X'.repeat(21) }), 'US').length);
  assert.ok(validateOrderPayload(payload(), 'IN').length, 'market mismatch');
  assert.ok(validateOrderPayload(payload({ exchange: 'CME', kind: 'future' }), 'US').length, 'no US futures broker');
  assert.ok(validateOrderPayload(payload({ limitPrice: undefined }), 'US').length);
  assert.ok(validateOrderPayload(payload({ quantity: 1.5 }), 'US').length);
  assert.ok(validateOrderPayload(payload({ kind: 'index' }), 'US').length);
  assert.deepEqual(validateOrderPayload(payload({ market: 'IN', exchange: 'NFO', symbol: 'NIFTY26DECFUT', kind: 'future', quantity: 1, units: 65 }), 'IN'), []);
});

async function withServer(options, fn) {
  const server = createServer(createApp({ appToken: TOKEN, ledger: new OrderLedger(tmp()), ...options }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, path, body, token = TOKEN) => fetch(base + path, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  try { await fn(call); } finally { server.close(); }
}

test('server: refuses a short app token at startup', () => {
  assert.throws(() => createApp({ appToken: 'short', ledger: new OrderLedger(tmp()) }));
});

test('server: wrong token → 401, unconfigured market → 404, health is open', async () => {
  await withServer({ adapters: {} }, async (call) => {
    assert.equal((await call('GET', '/v1/markets/US/capabilities', null, 'y'.repeat(40))).status, 401);
    assert.equal((await call('GET', '/v1/markets/US/capabilities', null, '')).status, 401);
    const missing = await call('GET', '/v1/markets/US/capabilities');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, 'not_configured');
    assert.deepEqual((await call('GET', '/health', null, '')).body, { ok: true, brokers: { IN: null, US: null } });
  });
});

test('server: order round trip, lookup by client ID, and error statuses the app understands', async () => {
  const broker = new FakeBroker();
  broker.id = 'fake';
  await withServer({ adapters: { US: broker } }, async (call) => {
    assert.equal((await call('GET', '/v1/markets/US/orders/by-client-id/TD000000000000000001')).status, 404);
    const placed = await call('POST', '/v1/markets/US/orders', payload());
    assert.equal(placed.status, 200);
    assert.equal(placed.body.order.brokerOrderID, 'B1');
    const again = await call('POST', '/v1/markets/US/orders', payload());
    assert.equal(again.body.order.brokerOrderID, 'B1');
    assert.equal(broker.placeCalls, 1);
    const found = await call('GET', '/v1/markets/US/orders/by-client-id/TD000000000000000001');
    assert.equal(found.status, 200);
    assert.equal(found.body.order.state, 'open');

    assert.equal((await call('POST', '/v1/markets/US/orders', { ...payload(), side: 'hold' })).status, 400);
    broker.mode = 'reject';
    const rejected = await call('POST', '/v1/markets/US/orders', payload({ clientOrderID: 'TD000000000000000002' }));
    assert.equal(rejected.status, 422);
    assert.match(rejected.body.error.message, /buying power/);
    broker.mode = 'dropBeforeAccept';
    const unknown = await call('POST', '/v1/markets/US/orders', payload({ clientOrderID: 'TD000000000000000003' }));
    assert.equal(unknown.status, 502);
    assert.equal(unknown.body.error.code, 'outcome_unknown');
  });
});

test('server: lookup while the same ID is in flight → 409, so the app keeps waiting', async () => {
  const broker = new FakeBroker();
  broker.id = 'fake';
  broker.delayMs = 150;
  await withServer({ adapters: { US: broker } }, async (call) => {
    const sending = call('POST', '/v1/markets/US/orders', payload());
    await new Promise((r) => setTimeout(r, 40));
    assert.equal((await call('GET', '/v1/markets/US/orders/by-client-id/TD000000000000000001')).status, 409);
    assert.equal((await call('POST', '/v1/markets/US/orders', payload())).status, 409);
    assert.equal((await sending).status, 200);
    assert.equal(broker.placeCalls, 1);
  });
});
