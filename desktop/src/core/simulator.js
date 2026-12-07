// Simulated prices for paper trading. Stocks, indices and commodity reference prices follow a geometric random walk;
// futures are priced from their underlying with cost of carry; options with Black–Scholes.
// Prices are random, not forecasts.

import { SeededRandom } from './random.js';
import { SCHEDULES, marketStatus } from './schedule.js';
import { dayOf } from './time.js';
import { round, roundToTick } from './decimal.js';
import { tickAt } from './instrument.js';
import { blackScholes, intrinsic, smiledVolatility } from './pricing.js';
import { underlyingID as specID } from './specs.js';

const SECONDS_PER_YEAR = 365.25 * 24 * 3600;
const HISTORY_CAPACITY = 900;
export const DEFAULT_SIMULATION = { marketMinutesPerTick: 1, practiceOutsideMarketHours: true };

function djb2Seed(id) {
  let h = 5381n;
  for (const ch of id) h = BigInt.asIntN(64, (h << 5n) + h + BigInt(ch.codePointAt(0)));
  return BigInt.asUintN(64, h);
}

export class MarketSimulator {
  /**
   * @param {import('./catalog.js').Catalog} catalog
   * @param {number} now
   * @param {{seed?: bigint|number, settings?: object, snapshot?: object}} options
   */
  constructor(catalog, now, { seed = 42, settings = DEFAULT_SIMULATION, snapshot = null } = {}) {
    this.settings = { ...DEFAULT_SIMULATION, ...settings };
    this.rates = { IN: 0.065, US: 0.04 };
    this.rng = SeededRandom.fromJSON(snapshot?.rng) ?? new SeededRandom(seed);
    this.underlyings = new Map();
    this.history = new Map();
    this.stepsSinceHistoryPoint = new Map();
    const saved = new Map((snapshot?.underlyings ?? []).map((u) => [u.id, u]));
    for (const spec of catalog.data.underlyings) {
      const id = specID(spec);
      const existing = saved.get(id);
      if (existing && Number.isFinite(existing.price) && existing.price > 0) {
        this.underlyings.set(id, { ...existing, schedule: spec.schedule, market: spec.market, tickSize: spec.tickSize, volatility: spec.volatility });
      } else {
        const gap = 1 + 0.006 * this.rng.nextGaussian();
        this.underlyings.set(id, {
          id, price: spec.samplePrice, previousClose: spec.samplePrice / gap, volatility: spec.volatility,
          tickSize: spec.tickSize, schedule: spec.schedule, market: spec.market,
          sessionDay: dayOf(now, SCHEDULES[spec.schedule].timeZone), lastUpdate: now,
        });
      }
    }
    for (const id of this.underlyings.keys()) this.backfillHistory(id, now);
  }

  snapshot() {
    const underlyings = [...this.underlyings.values()].sort((a, b) => a.id.localeCompare(b.id));
    return { underlyings, rng: this.rng.toJSON() };
  }

  isMoving(u, now) {
    return this.settings.practiceOutsideMarketHours || marketStatus(u.schedule, now).isOpen;
  }

  /** Advances every underlying by one tick. */
  step(now) {
    for (const id of [...this.underlyings.keys()].sort()) {
      const u = this.underlyings.get(id);
      const today = dayOf(now, SCHEDULES[u.schedule].timeZone);
      if (today !== u.sessionDay) {
        u.previousClose = u.price;
        u.sessionDay = today;
      }
      if (this.isMoving(u, now)) {
        const dt = this.settings.marketMinutesPerTick / (252 * SCHEDULES[u.schedule].sessionMinutes);
        const z = this.rng.nextGaussian();
        u.price *= Math.exp(-0.5 * u.volatility * u.volatility * dt + u.volatility * Math.sqrt(dt) * z);
        u.lastUpdate = now;
        this.recordHistory(id, u.price, now);
      }
    }
  }

  /** Practice control: moves an underlying by a percentage (for example to see a resting limit order fill). */
  nudge(underlyingId, percent, now) {
    const u = this.underlyings.get(underlyingId);
    if (!u) return;
    u.price *= 1 + percent / 100;
    u.lastUpdate = now;
    this.recordHistory(underlyingId, u.price, now, true);
  }

  /** Sets an underlying's price exactly (tests and practice). */
  setPrice(underlyingId, price, now) {
    const u = this.underlyings.get(underlyingId);
    if (!u) return;
    u.price = price;
    u.lastUpdate = now;
    this.recordHistory(underlyingId, price, now, true);
  }

  underlyingIDFor(i) { return i.underlyingID ?? i.id; }

  spot(i) { return this.underlyings.get(this.underlyingIDFor(i))?.price ?? null; }

  /** Theoretical price of any instrument given an underlying spot. */
  theoreticalPrice(i, spot, time) {
    const years = Math.max(0, ((i.expiry ?? time) - time) / 1000 / SECONDS_PER_YEAR);
    switch (i.kind) {
      case 'future':
        return spot * Math.exp((i.carryRate ?? 0) * years);
      case 'option': {
        const u = this.underlyings.get(this.underlyingIDFor(i));
        if (i.strike === undefined || !i.right || !u) return 0;
        if (years <= 0) return intrinsic(i.right, spot, i.strike);
        const vol = smiledVolatility(u.volatility, spot, i.strike);
        return blackScholes(i.right, spot, i.strike, years, this.rates[i.market] ?? 0, vol);
      }
      default:
        return spot;
    }
  }

  quote(i, now) {
    const u = this.underlyings.get(this.underlyingIDFor(i));
    if (!u) return null;
    const raw = round(this.theoreticalPrice(i, u.price, now), 6);
    const prevRaw = round(this.theoreticalPrice(i, u.previousClose, now), 6);
    const tick = tickAt(i, raw);
    let last = roundToTick(raw, tick);
    if (i.kind === 'option') last = Math.max(last, tick);
    const previous = Math.max(roundToTick(prevRaw, tick), i.kind === 'option' ? tick : 0);
    let half;
    switch (i.kind) {
      case 'index': half = 0; break;
      case 'stock': case 'etf': half = Math.max(tick, roundToTick(last * 0.0002, tick, 'up')); break;
      case 'future': half = tick; break;
      default: half = Math.max(tick, roundToTick(last * 0.01, tick, 'up'));
    }
    const bid = Math.max(i.kind === 'index' ? last : tick, roundToTick(last - half, tick, 'down'));
    const ask = roundToTick(last + half, tick, 'up');
    return {
      instrumentID: i.id, last, bid: Math.min(bid, last), ask: Math.max(ask, last), previousClose: previous,
      timestamp: u.lastUpdate, source: 'simulated',
    };
  }

  /** Chart series for any instrument, derived from its underlying's path. */
  historyFor(i) {
    const points = this.history.get(this.underlyingIDFor(i)) ?? [];
    if (i.kind === 'stock' || i.kind === 'etf' || i.kind === 'index') return points;
    return points.map((p) => ({ time: p.time, price: this.theoreticalPrice(i, p.price, p.time) }));
  }

  recordHistory(id, price, now, force = false) {
    const count = (this.stepsSinceHistoryPoint.get(id) ?? 0) + 1;
    if (!force && count < 5) {
      this.stepsSinceHistoryPoint.set(id, count);
      return;
    }
    this.stepsSinceHistoryPoint.set(id, 0);
    const points = this.history.get(id) ?? [];
    points.push({ time: now, price });
    if (points.length > HISTORY_CAPACITY) points.splice(0, points.length - HISTORY_CAPACITY);
    this.history.set(id, points);
  }

  /** Synthetic intraday history ending at the current price (one point per simulated minute, 6 hours back). */
  backfillHistory(id, now) {
    const u = this.underlyings.get(id);
    const local = new SeededRandom(djb2Seed(id));
    const dt = 1 / (252 * SCHEDULES[u.schedule].sessionMinutes);
    let price = u.price;
    const points = [{ time: now, price }];
    for (let k = 1; k <= 360; k += 1) {
      price /= Math.exp(u.volatility * Math.sqrt(dt) * local.nextGaussian());
      points.push({ time: now - 60000 * k, price });
    }
    this.history.set(id, points.reverse());
  }
}

/** Price lookup the engine uses: quotes and underlying prices at one moment. */
export function simulatorPrices(simulator, now) {
  return {
    quote: (i) => simulator.quote(i, now),
    underlyingPrice: (i) => {
      const s = simulator.spot(i);
      return s === null ? null : round(s, 4);
    },
  };
}
