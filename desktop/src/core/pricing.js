// Option pricing and margin estimates.

import { round } from './decimal.js';
import { unitsPerContract } from './instrument.js';

/** Cumulative standard normal distribution (Hart 1968, double precision; as given by West 2005). */
export function normalCDF(x) {
  const z = Math.abs(x);
  let c;
  if (z > 37) {
    c = 0;
  } else {
    const e = Math.exp(-z * z / 2);
    if (z < 7.07106781186547) {
      let n = 3.52624965998911e-2 * z + 0.700383064443688;
      n = n * z + 6.37396220353165;
      n = n * z + 33.912866078383;
      n = n * z + 112.079291497871;
      n = n * z + 221.213596169931;
      n = n * z + 220.206867912376;
      let d = 8.83883476483184e-2 * z + 1.75566716318264;
      d = d * z + 16.064177579207;
      d = d * z + 86.7807322029461;
      d = d * z + 296.564248779674;
      d = d * z + 637.333633378831;
      d = d * z + 793.826512519948;
      d = d * z + 440.413735824752;
      c = (e * n) / d;
    } else {
      let f = z + 0.65;
      f = z + 4 / f;
      f = z + 3 / f;
      f = z + 2 / f;
      f = z + 1 / f;
      c = e / f / 2.506628274631;
    }
  }
  return x <= 0 ? c : 1 - c;
}

export function intrinsic(right, spot, strike) {
  return right === 'call' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
}

/** European option value (Black–Scholes). Used so simulated option prices move with their underlying and decay. */
export function blackScholes(right, spot, strike, years, rate, volatility) {
  if (!(spot > 0) || !(strike > 0)) return 0;
  if (!(years > 0) || !(volatility > 0)) return intrinsic(right, spot, strike);
  const sqrtT = Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (rate + 0.5 * volatility * volatility) * years) / (volatility * sqrtT);
  const d2 = d1 - volatility * sqrtT;
  const discount = Math.exp(-rate * years);
  return right === 'call'
    ? spot * normalCDF(d1) - strike * discount * normalCDF(d2)
    : strike * discount * normalCDF(-d2) - spot * normalCDF(-d1);
}

/** Simple volatility smile with a put skew, so out-of-the-money puts are a little richer than calls. */
export function smiledVolatility(atm, spot, strike) {
  const m = Math.log(strike / spot);
  return Math.max(0.05, atm * (1 + 2.5 * m * m) - 0.25 * m * atm);
}

// Margin estimates. Brokers compute the binding number at order time; these are labelled "est." in the app.

/** Initial margin to open `contracts` futures at `price`. */
export function futuresMargin(i, price, contracts) {
  const m = i.margin;
  if (m?.type === 'percentOfNotional') return round(price * contracts * unitsPerContract(i) * m.rate, 2);
  if (m?.type === 'fixedPerContract') return round(m.perContract * contracts, 2);
  return round(price * contracts * unitsPerContract(i) * 0.2, 2);
}

/**
 * Margin to hold `contracts` short options.
 * - US (Cboe / Reg-T naked rule, per share): premium + max(20% × underlying − out-of-the-money amount,
 *   10% × underlying for calls or 10% × strike for puts), × multiplier.
 * - India: % of underlying notional (approximates SPAN + exposure for a naked short).
 */
export function shortOptionMargin(i, optionPrice, underlyingPrice, contracts) {
  if (i.strike === undefined || !i.right) return 0;
  const m = i.margin;
  if (m?.type === 'regT') {
    const s = underlyingPrice;
    const otm = i.right === 'call' ? Math.max(0, i.strike - s) : Math.max(0, s - i.strike);
    const floor = i.right === 'call' ? s * 0.10 : i.strike * 0.10;
    const perShare = optionPrice + Math.max(s * 0.20 - otm, floor);
    return round(perShare * i.multiplier * i.lotSize * contracts, 2);
  }
  if (m?.type === 'percentOfUnderlying') return round(underlyingPrice * contracts * unitsPerContract(i) * m.rate, 2);
  return round(underlyingPrice * contracts * unitsPerContract(i) * 0.2, 2);
}
