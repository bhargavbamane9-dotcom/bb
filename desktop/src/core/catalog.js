// Instruments available for paper trading, with futures contracts and option chains generated for the current date.

import { SAMPLE_DATA } from './sampleData.js';
import { upcoming } from './expiry.js';
import { underlyingID, underlyingInstrument, futuresContract, optionExpiries, optionContract, strikesAround } from './specs.js';
import { isDerivative, displayName } from './instrument.js';

export class Catalog {
  constructor(now, data = SAMPLE_DATA) {
    this.generatedAt = now;
    this.data = data;
    this.underlyingSpecs = new Map(data.underlyings.map((s) => [underlyingID(s), s]));
    this.underlyings = data.underlyings.map(underlyingInstrument);
    this.futures = [];
    for (const spec of data.futures) {
      const underlying = this.underlyingSpecs.get(spec.underlyingID);
      if (!underlying) continue;
      const expiries = upcoming(spec.rule, spec.schedule, spec.expiryHour, spec.expiryMinute, now, spec.contractsListed);
      for (const e of expiries) this.futures.push(futuresContract(spec, e, underlying));
    }
    this.byID = new Map([...this.underlyings, ...this.futures].map((i) => [i.id, i]));
  }

  instrument(id) { return this.byID.get(id) ?? null; }
  underlyingSpec(id) { return this.underlyingSpecs.get(id) ?? null; }
  underlyingsIn(market) { return this.underlyings.filter((i) => i.market === market); }
  futuresIn(market) { return this.futures.filter((i) => i.market === market); }

  futuresFor(underlyingId) {
    return this.futures.filter((i) => i.underlyingID === underlyingId)
      .sort((a, b) => (a.productCode ?? '').localeCompare(b.productCode ?? '') || (a.expiry ?? 0) - (b.expiry ?? 0));
  }

  optionsSpec(underlyingId) { return this.data.options.find((o) => o.underlyingID === underlyingId) ?? null; }
  hasFutures(id) { return this.data.futures.some((f) => f.underlyingID === id); }
  hasOptions(id) { return this.optionsSpec(id) !== null; }

  optionExpiries(underlyingId, now = this.generatedAt) {
    const spec = this.optionsSpec(underlyingId);
    return spec ? optionExpiries(spec, now) : [];
  }

  /** Calls and puts grouped by strike for one expiry, centred on `centerPrice`. */
  optionChain(underlyingId, expiry, centerPrice, strikesEachSide = 10) {
    const spec = this.optionsSpec(underlyingId);
    const underlying = this.underlyingSpecs.get(underlyingId);
    if (!spec || !underlying) return [];
    return strikesAround(centerPrice, spec.strikeInterval, strikesEachSide).map((strike) => ({
      strike,
      call: optionContract(spec, expiry, strike, 'call', underlying),
      put: optionContract(spec, expiry, strike, 'put', underlying),
    }));
  }

  /** Ranks exact symbol, then prefix, then substring matches; underlyings before futures. */
  search(query, market = null) {
    const q = String(query ?? '').trim().toUpperCase();
    if (!q) return [];
    const pool = [...this.underlyings, ...this.futures].filter((i) => !market || i.market === market);
    const score = (i) => {
      const symbol = i.symbol.toUpperCase();
      const product = (i.productCode ?? '').toUpperCase();
      const name = i.name.toUpperCase();
      const display = displayName(i).toUpperCase();
      let s = null;
      if (symbol === q || (i.kind === 'future' && product === q)) s = 0;
      else if (symbol.startsWith(q) || (product && product.startsWith(q))) s = 1;
      else if (name.startsWith(q)) s = 2;
      else if (name.includes(q) || display.includes(q) || symbol.includes(q)) s = 3;
      return s === null ? null : s * 10 + (isDerivative(i) ? 5 : 0);
    };
    return pool.map((i) => [i, score(i)]).filter(([, s]) => s !== null)
      .sort(([a, sa], [b, sb]) => sa - sb || (a.expiry ?? -Infinity) - (b.expiry ?? -Infinity) || a.symbol.localeCompare(b.symbol))
      .map(([i]) => i);
  }
}

export const DEFAULT_WATCHLIST = ['NSE:NIFTY', 'NSE:RELIANCE', 'NSE:HDFCBANK', 'NSE:INFY', 'NSE:TCS',
  'NYSEARCA:SPY', 'NASDAQ:AAPL', 'NASDAQ:NVDA', 'NASDAQ:MSFT', 'NASDAQ:TSLA'];
