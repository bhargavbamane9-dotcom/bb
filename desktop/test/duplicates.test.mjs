import test from 'node:test';
import assert from 'node:assert/strict';
import { PaperTradingEngine } from '../src/core/engine.js';
import { OrderSubmissionCoordinator, BrokerError, BackendClient, newClientOrderID, livePayload, interpretResponse } from '../src/core/live.js';
import { MONDAY_IST, FixedPrices, request, stock, sequentialIds } from './helpers.mjs';

test('The paper engine rejects a second submission with the same client order ID', () => {
  const reliance = stock();
  const engine = new PaperTradingEngine(undefined, { newId: sequentialIds() });
  const prices = new FixedPrices(MONDAY_IST);
  prices.set(reliance, 1500, 1500.10);
  const ticket = request(reliance, 'buy', 'market', 1);
  const first = engine.submit(ticket, prices.quote(reliance), prices, MONDAY_IST);
  assert.throws(() => engine.submit(ticket, prices.quote(reliance), prices, MONDAY_IST),
    (e) => e.code === 'duplicateClientOrderID' && e.existingOrderID === first.id);
  assert.equal(engine.state.orders.length, 1);
  assert.equal(engine.position(reliance.id).quantity, 1, 'bought once, not twice');
  const preview = engine.preview(ticket, prices.quote(reliance), prices, MONDAY_IST);
  assert.equal(preview.canSubmit, false, 'the review screen blocks a ticket that was already placed');
});

test('Client order IDs fit broker limits and are unique', () => {
  const ids = new Set();
  for (let k = 0; k < 2000; k += 1) {
    const id = newClientOrderID();
    assert.match(id, /^TD[A-HJ-NP-Z2-9]{18}$/);
    ids.add(id);
  }
  assert.equal(ids.size, 2000);
});

/** A fake broker behind the backend. `script` decides what each placeOrder call does. */
class FakeBroker {
  constructor({ placeBehaviour, lookups = [] }) {
    this.placeBehaviour = placeBehaviour;
    this.lookups = lookups;
    this.orders = new Map();
    this.placeCalls = 0;
    this.lookupCalls = 0;
  }
  async placeOrder(payload) {
    this.placeCalls += 1;
    return this.placeBehaviour(payload, this);
  }
  async orderStatus(clientOrderID) {
    this.lookupCalls += 1;
    const next = this.lookups.shift();
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(clientOrderID, this);
    return this.orders.get(clientOrderID) ?? null;
  }
  accept(payload) {
    const status = { brokerOrderID: `B${this.orders.size + 1}`, clientOrderID: payload.clientOrderID, state: 'open', filledQuantity: 0 };
    this.orders.set(payload.clientOrderID, status);
    return status;
  }
}

const payload = () => livePayload(request(stock(), 'buy', 'limit', 1, 1500));
const fast = { checkDelayMs: 0, wait: async () => {} };

test('A connection drop after the broker accepted does not create a second order', async () => {
  const broker = new FakeBroker({ placeBehaviour: (p, b) => { b.accept(p); throw new BrokerError('transport', 'The network connection was lost.'); } });
  const c = new OrderSubmissionCoordinator(payload(), broker, fast);
  await c.submit();
  assert.equal(c.phase.name, 'submitted');
  assert.equal(c.phase.status.brokerOrderID, 'B1');
  await c.submit();
  assert.equal(broker.placeCalls, 1, 'never re-sent');
  assert.equal(c.sendCount, 1);
});

test('A server error after accept is reconciled, not retried', async () => {
  const broker = new FakeBroker({ placeBehaviour: (p, b) => { b.accept(p); throw new BrokerError('server', 'Bad gateway', 502); } });
  const c = new OrderSubmissionCoordinator(payload(), broker, fast);
  await c.submit();
  assert.equal(c.phase.name, 'submitted');
  assert.equal(broker.placeCalls, 1);
});

test('A drop before reaching the broker allows one safe retry with the same ID', async () => {
  let attempt = 0;
  const seen = [];
  const broker = new FakeBroker({
    placeBehaviour: (p, b) => {
      attempt += 1;
      seen.push(p.clientOrderID);
      if (attempt === 1) throw new BrokerError('transport', 'timed out');
      return b.accept(p);
    },
  });
  const c = new OrderSubmissionCoordinator(payload(), broker, { ...fast, confirmationChecks: 3 });
  await c.submit();
  assert.equal(c.phase.name, 'safeToRetry');
  assert.equal(broker.lookupCalls, 3, 'asked the broker 3 times before allowing a retry');
  await c.submit();
  assert.equal(c.phase.name, 'submitted');
  assert.equal(broker.placeCalls, 2);
  assert.equal(seen[0], seen[1], 'the retry reuses the same client order ID');
});

test('A retry is blocked while the broker cannot be reached', async () => {
  const broker = new FakeBroker({
    placeBehaviour: () => { throw new BrokerError('transport', 'offline'); },
    lookups: [new BrokerError('transport', 'still offline')],
  });
  const c = new OrderSubmissionCoordinator(payload(), broker, fast);
  await c.submit();
  assert.equal(c.phase.name, 'outcomeUnknown');
  assert.match(c.phase.message, /Check again before retrying/);
  assert.equal(c.canSubmit, false);
  await c.submit();
  assert.equal(broker.placeCalls, 1, 'no retry while the outcome is unknown');
  await c.reconcile();
  assert.equal(c.phase.name, 'safeToRetry', 'once the broker answers "no such order", retry is allowed');
});

test('A broker that shows the order a moment late is waited for', async () => {
  const broker = new FakeBroker({
    placeBehaviour: (p, b) => { b.pending = p; throw new BrokerError('transport', 'lost'); },
    lookups: [() => null, (id, b) => b.accept(b.pending)],
  });
  const c = new OrderSubmissionCoordinator(payload(), broker, fast);
  await c.submit();
  assert.equal(c.phase.name, 'submitted');
  assert.equal(broker.placeCalls, 1);
});

test('A double click sends once', async () => {
  let release;
  const broker = new FakeBroker({ placeBehaviour: (p, b) => new Promise((resolve) => { release = () => resolve(b.accept(p)); }) });
  const c = new OrderSubmissionCoordinator(payload(), broker, fast);
  const first = c.submit();
  const second = c.submit();
  release();
  await Promise.all([first, second]);
  assert.equal(broker.placeCalls, 1);
  assert.equal(c.phase.name, 'submitted');
});

test('A rejection is final', async () => {
  const broker = new FakeBroker({ placeBehaviour: () => { throw new BrokerError('rejected', 'Insufficient margin', 422); } });
  const c = new OrderSubmissionCoordinator(payload(), broker, fast);
  await c.submit();
  assert.equal(c.phase.name, 'rejected');
  assert.equal(c.canSubmit, false);
  await c.submit();
  assert.equal(broker.placeCalls, 1);
});

test('Backend HTTP statuses map to the right outcome', async () => {
  assert.throws(() => interpretResponse({ transportError: 'ECONNRESET' }), (e) => e.kind === 'transport' && e.outcomeIsUnknown);
  assert.throws(() => interpretResponse({ status: 502, body: { error: { message: 'outcome_unknown' } } }), (e) => e.kind === 'server' && e.outcomeIsUnknown);
  assert.throws(() => interpretResponse({ status: 409, body: {} }), (e) => e.kind === 'duplicate' && e.outcomeIsUnknown);
  assert.throws(() => interpretResponse({ status: 422, body: { error: { message: 'no funds' } } }), (e) => e.kind === 'rejected' && !e.outcomeIsUnknown && e.message === 'no funds');
  assert.throws(() => interpretResponse({ status: 401, body: {} }), (e) => e.kind === 'unauthorized');
  const client = new BackendClient(async () => ({ status: 404, body: { error: { message: 'not found' } } }));
  assert.equal(await client.orderStatus('TDX', 'IN'), null, '404 on lookup means the broker has no such order');
});
