import { Catalog } from '../src/core/catalog.js';
import { dayAt } from '../src/core/time.js';

/** Monday 7 Dec 2026, 10:30 IST (05:00 UTC): NSE open, US closed. */
export const MONDAY_IST = dayAt('2026-12-07', 10, 30, 'Asia/Kolkata');
/** Monday 7 Dec 2026, 11:00 ET: US open, NSE closed. */
export const MONDAY_ET = dayAt('2026-12-07', 11, 0, 'America/New_York');

export const catalogIST = new Catalog(MONDAY_IST);
export const catalogET = new Catalog(MONDAY_ET);

/** Hand-set prices for deterministic engine tests. */
export class FixedPrices {
  constructor(now) { this.now = now; this.quotes = new Map(); this.underlying = new Map(); }
  set(i, bid, ask, last = null) {
    this.quotes.set(i.id, { instrumentID: i.id, last: last ?? (bid + ask) / 2, bid, ask, previousClose: last ?? bid, timestamp: this.now, source: 'simulated' });
  }
  quote(i) { return this.quotes.get(i.id) ?? null; }
  underlyingPrice(i) {
    if (i.underlyingID) return this.underlying.get(i.underlyingID) ?? null;
    return this.quotes.get(i.id)?.last ?? null;
  }
}

export function stock(symbol = 'RELIANCE', market = 'IN') {
  return catalogIST.search(symbol, market).find((i) => i.symbol === symbol);
}

export function sequentialIds() {
  let n = 0;
  return () => `id-${++n}`;
}

let ticket = 0;
export function request(instrument, side, type, quantity, limitPrice = null, clientOrderID = null) {
  ticket += 1;
  return { clientOrderID: clientOrderID ?? `TDTEST${String(ticket).padStart(14, '0')}`, instrument, side, type, quantity, limitPrice };
}
