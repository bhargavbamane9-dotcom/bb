import { JsonFile, BrokerError } from './util.mjs';

/**
 * Remembers every client order ID the backend has sent to a broker, so that one tap can never become two orders:
 *
 * - While an ID is being submitted, a second request with the same ID gets 409 (no second send).
 * - Before sending, the broker is asked whether it already has an order with this ID. If it does, that order is
 *   returned instead of placing a new one. If the broker can't be asked, nothing is sent.
 * - If a send ends with an unknown outcome (timeout, dropped connection, broker 5xx), the ID is marked `unknown`.
 *   A later retry first asks the broker again, and must wait a short quiet period so a slow broker can catch up.
 * - The same ID with different order details is refused.
 *
 * Entries are written to disk before the broker is called, so a backend crash mid-send is also treated as unknown.
 */
export class OrderLedger {
  constructor(path, { quietPeriodMs = 3000, now = () => Date.now() } = {}) {
    this.file = new JsonFile(path, { orders: {} });
    this.inFlight = new Set();
    this.quietPeriodMs = quietPeriodMs;
    this.now = now;
    for (const entry of Object.values(this.file.value.orders)) {
      if (entry.state === 'submitting') entry.state = 'unknown';
    }
  }

  static fingerprint(p) {
    return [p.market, p.exchange, p.symbol, p.side, p.type, p.quantity, p.units, p.limitPrice ?? ''].join('|');
  }

  get(id) { return this.file.value.orders[id]; }

  isInFlight(id) { return this.inFlight.has(id); }

  put(id, entry) {
    this.file.value.orders[id] = { ...this.get(id), ...entry, updatedAt: new Date(this.now()).toISOString() };
    this.file.save();
  }

  /**
   * Places `payload` through `adapter` at most once per clientOrderID.
   * Returns the broker's order status, or throws a BrokerError.
   */
  async place(adapter, payload) {
    const id = payload.clientOrderID;
    if (this.inFlight.has(id)) throw new BrokerError('duplicate', 'This order is already being sent. Check its status instead of resending.', 409);
    const existing = this.get(id);
    const fingerprint = OrderLedger.fingerprint(payload);
    if (existing && existing.fingerprint !== fingerprint) {
      throw new BrokerError('rejected', 'This client order ID was already used for a different order.', 422);
    }
    if (existing?.state === 'unknown' && this.now() - Date.parse(existing.attemptedAt) < this.quietPeriodMs) {
      throw new BrokerError('duplicate', 'The previous attempt is still being confirmed with the broker. Check again in a few seconds.', 409);
    }
    this.inFlight.add(id);
    try {
      // Ask first. Throws (and sends nothing) if the broker can't be reached.
      const found = await adapter.findOrderByClientId(id);
      if (found) {
        this.put(id, { fingerprint, state: 'done', brokerOrderID: found.brokerOrderID });
        return found;
      }
      if (existing?.state === 'done') {
        throw new BrokerError('unknown', 'The broker accepted this order earlier but no longer lists it. Check the broker app before retrying.', 502);
      }
      if (existing?.state === 'rejected') {
        throw new BrokerError('rejected', existing.message || 'Rejected by broker', 422);
      }
      this.put(id, { fingerprint, state: 'submitting', attemptedAt: new Date(this.now()).toISOString(), attempts: (existing?.attempts || 0) + 1 });
      try {
        const status = await adapter.placeOrder(payload);
        this.put(id, { state: status.state === 'rejected' ? 'rejected' : 'done', brokerOrderID: status.brokerOrderID, message: status.message });
        return status;
      } catch (err) {
        if (err.kind === 'rejected' || err.kind === 'permission') this.put(id, { state: 'rejected', message: err.message });
        else if (err.kind === 'session') this.put(id, { state: 'not_sent', message: err.message });
        else this.put(id, { state: 'unknown', message: err.message });
        throw err;
      }
    } finally {
      this.inFlight.delete(id);
    }
  }
}
