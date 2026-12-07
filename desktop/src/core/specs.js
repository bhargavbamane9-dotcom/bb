// Product specifications: how futures contracts and options are generated from a product's rules.

import { makeInstrument } from './instrument.js';
import { ymLabel, ymAbbrev, ymCmeCode, ymCompare, parseDay } from './time.js';
import { upcoming, upcomingWeekly, upcomingDaily, mergeExpiries } from './expiry.js';
import { roundToTick, round } from './decimal.js';
import * as Format from './format.js';

/**
 * Lot sizes are set per contract. NSE/BSE revise them periodically, so a lot size can differ between expiries of
 * the same product (e.g. SENSEX 20 for Dec 2026 contracts, 25 from Jan 2027).
 * { type: 'fixed', size } | { type: 'changesFrom', month: {year, month}, before, after }
 */
export function lotSizeFor(rule, contractMonth) {
  if (rule.type === 'fixed') return rule.size;
  return ymCompare(contractMonth, rule.month) < 0 ? rule.before : rule.after;
}

export const underlyingID = (spec) => `${spec.exchange}:${spec.symbol}`;

export function underlyingInstrument(spec) {
  return makeInstrument({
    symbol: spec.symbol, name: spec.name, market: spec.market, exchange: spec.exchange, kind: spec.kind,
    schedule: spec.schedule, tickSize: spec.tickSize,
  });
}

export function futuresContract(spec, expiry, underlying) {
  const m = expiry.contractMonth;
  const symbol = spec.symbolStyle === 'india'
    ? `${spec.root}${m.year % 100}${ymAbbrev(m).toUpperCase()}FUT`
    : `${spec.root}${ymCmeCode(m)}${m.year % 10}`;
  return makeInstrument({
    symbol, name: `${spec.name} ${ymLabel(m)}`, market: spec.market, exchange: spec.exchange, kind: 'future',
    schedule: spec.schedule, tickSize: spec.tickSize, lotSize: lotSizeFor(spec.lotSize, m), multiplier: spec.multiplier,
    underlyingID: spec.underlyingID, underlyingSymbol: underlying.name, productCode: spec.root, expiry: expiry.date,
    contractMonth: ymLabel(m), settlement: spec.settlement, isMonthlyExpiry: true, multiplierUnit: spec.multiplierUnit,
    margin: spec.margin, carryRate: spec.carryRate,
  });
}

export function optionExpiries(spec, now) {
  const monthly = upcoming(spec.monthlyRule, spec.schedule, spec.expiryHour, spec.expiryMinute, now, spec.monthlyCount);
  let short = [];
  if (spec.dailyExpiries) {
    short = upcomingDaily(spec.schedule, spec.expiryHour, spec.expiryMinute, now, spec.shortDatedCount);
  } else if (spec.weeklyWeekday) {
    short = upcomingWeekly(spec.weeklyWeekday, spec.schedule, spec.expiryHour, spec.expiryMinute, now, spec.shortDatedCount);
  }
  return mergeExpiries(short, monthly);
}

const pad = (n, w) => String(n).padStart(w, '0');

/** Exchange trading symbol: NIFTY26DEC26000CE (monthly), NIFTY26D0826000CE (weekly), AAPL261218C00250000 (OCC). */
export function optionSymbol(spec, expiry, strike, right) {
  const d = parseDay(expiry.day);
  const yy = pad(d.year % 100, 2);
  if (spec.symbolStyle === 'india') {
    const code = right === 'call' ? 'CE' : 'PE';
    if (expiry.isMonthly) return `${spec.root}${yy}${ymAbbrev(expiry.contractMonth).toUpperCase()}${Format.strike(strike)}${code}`;
    const monthCode = d.month <= 9 ? String(d.month) : ['O', 'N', 'D'][d.month - 10];
    return `${spec.root}${yy}${monthCode}${pad(d.day, 2)}${Format.strike(strike)}${code}`;
  }
  const thousandths = round(strike * 1000, 0);
  return `${spec.root}${yy}${pad(d.month, 2)}${pad(d.day, 2)}${right === 'call' ? 'C' : 'P'}${pad(thousandths, 8)}`;
}

export function optionContract(spec, expiry, strike, right, underlying) {
  return makeInstrument({
    symbol: optionSymbol(spec, expiry, strike, right),
    name: `${underlying.name} ${Format.strike(strike)} ${right === 'call' ? 'Call' : 'Put'}`,
    market: spec.market, exchange: spec.exchange, kind: 'option', schedule: spec.schedule, tickSize: spec.tickSize,
    lotSize: lotSizeFor(spec.lotSize, expiry.contractMonth), multiplier: spec.multiplier, underlyingID: spec.underlyingID,
    underlyingSymbol: underlying.symbol, productCode: spec.root, expiry: expiry.date, contractMonth: ymLabel(expiry.contractMonth),
    strike, right, exerciseStyle: spec.exerciseStyle, settlement: spec.settlement, isMonthlyExpiry: expiry.isMonthly,
    margin: spec.margin, tickSizeBelow3: spec.tickSizeBelow3,
  });
}

/** Strikes centred on `center`: [center − n·step … center + n·step], positive only. */
export function strikesAround(center, step, each) {
  const mid = roundToTick(center, step);
  const strikes = [];
  for (let k = -each; k <= each; k += 1) {
    const s = round(mid + k * step, 6);
    if (s > 0) strikes.push(s);
  }
  return strikes;
}
