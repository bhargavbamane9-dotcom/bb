// Instruments are plain JSON objects so they can be saved and sent over IPC unchanged.
//
// Sizing convention used everywhere:
// - Order quantity is in shares for stocks/ETFs and in lots/contracts for futures and options.
// - lotSize = units in one lot (NSE/BSE F&O, e.g. NIFTY = 65). It is 1 for US contracts.
// - multiplier = currency value of a one-point move per unit (US options = 100, ES = 50). It is 1 in India.
// - Value of an order = price × quantity × lotSize × multiplier (unitsPerContract).

import { MARKETS, CURRENCIES, exchangeName, KIND_LABELS } from './market.js';
import { SCHEDULES } from './schedule.js';
import * as Format from './format.js';

export function makeInstrument(fields) {
  const i = {
    symbol: fields.symbol,
    name: fields.name ?? fields.symbol,
    market: fields.market,
    exchange: fields.exchange,
    kind: fields.kind,
    schedule: fields.schedule ?? (fields.market === 'IN' ? 'nse' : 'usEquity'),
    tickSize: Number(fields.tickSize ?? (fields.market === 'IN' ? 0.05 : 0.01)),
    lotSize: Math.max(1, Math.round(Number(fields.lotSize ?? 1))),
    multiplier: Number(fields.multiplier ?? 1),
  };
  i.id = fields.id ?? `${i.exchange}:${i.symbol}`;
  const optional = ['underlyingID', 'underlyingSymbol', 'productCode', 'contractMonth', 'right', 'exerciseStyle',
    'settlement', 'isMonthlyExpiry', 'multiplierUnit', 'margin', 'carryRate', 'tickSizeBelow3'];
  for (const key of optional) if (fields[key] !== undefined && fields[key] !== null) i[key] = fields[key];
  if (fields.strike !== undefined && fields.strike !== null) i.strike = Number(fields.strike);
  if (fields.expiry !== undefined && fields.expiry !== null) {
    i.expiry = typeof fields.expiry === 'number' ? fields.expiry : Date.parse(fields.expiry);
  }
  return i;
}

/** Accepts instruments from the backend (ISO dates, Swift-style enums) and returns the app's shape. */
export function normalizeInstrument(raw) {
  if (!raw || !raw.symbol || !raw.exchange) return null;
  const fields = { ...raw };
  if (fields.margin && !fields.margin.type) {
    const [type] = Object.keys(fields.margin);
    const inner = fields.margin[type];
    fields.margin = { type, rate: inner?._0 ?? inner, perContract: inner?._0 ?? inner };
  }
  if (!fields.market) fields.market = ['NSE', 'BSE', 'NFO', 'BFO', 'MCX', 'CDS'].includes(fields.exchange) ? 'IN' : 'US';
  if (!SCHEDULES[fields.schedule]) fields.schedule = undefined;
  return makeInstrument(fields);
}

export const currencyOf = (i) => MARKETS[i.market].currency;
export const timeZoneOf = (i) => (SCHEDULES[i.schedule] ?? SCHEDULES.usEquity).timeZone;
export const isDerivative = (i) => i.kind === 'future' || i.kind === 'option';
export const isTradable = (i) => i.kind !== 'index';
export const unitsPerContract = (i) => i.lotSize * i.multiplier;
export const isExpired = (i, now) => i.expiry !== undefined && now >= i.expiry;

/** Minimum price increment at a given price (US Penny Interval Program: $0.01 below $3). */
export function tickAt(i, p) {
  if (i.tickSizeBelow3 && p < 3) return i.tickSizeBelow3;
  return i.tickSize;
}

export function quantityUnit(i, count) {
  let singular;
  if (i.kind === 'stock' || i.kind === 'etf' || i.kind === 'index') singular = 'share';
  else singular = i.market === 'IN' ? 'lot' : 'contract';
  return count === 1 ? singular : `${singular}s`;
}

/** "2 lots (130 units)" / "3 contracts" / "10 shares" */
export function quantityDescription(i, quantity) {
  const base = `${Format.integer(quantity)} ${quantityUnit(i, quantity)}`;
  if (isDerivative(i) && i.lotSize > 1) return `${base} (${Format.integer(quantity * i.lotSize)} units)`;
  return base;
}

const rightLabel = (r) => (r === 'call' ? 'Call' : 'Put');
const indiaCode = (r) => (r === 'call' ? 'CE' : 'PE');

/** "NIFTY 29 DEC 2026 26000 CE", "AAPL 18 Dec 2026 $250 Call", "ES Mar 2027 (ESH7)", "NIFTY DEC 2026 FUT". */
export function displayName(i) {
  switch (i.kind) {
    case 'future': {
      const month = i.contractMonth ?? '';
      if (i.market === 'IN') return `${i.productCode ?? i.symbol} ${month.toUpperCase()} FUT`;
      return `${i.productCode ?? i.symbol} ${month} (${i.symbol})`;
    }
    case 'option': {
      if (i.expiry === undefined || i.strike === undefined || !i.right) return i.symbol;
      const d = Format.day(i.expiry, timeZoneOf(i));
      if (i.market === 'IN') return `${i.productCode ?? i.symbol} ${d.toUpperCase()} ${Format.strike(i.strike)} ${indiaCode(i.right)}`;
      return `${i.productCode ?? i.symbol} ${d} $${Format.strike(i.strike)} ${rightLabel(i.right)}`;
    }
    default:
      return i.symbol;
  }
}

/** "Lot size 65 · 1 lot = 65 units", "Multiplier ×100 · 1 contract = 100 shares". */
export function sizeDescription(i) {
  switch (i.kind) {
    case 'stock': case 'etf': return '1 share';
    case 'index': return 'Not tradable';
    default: {
      if (i.market === 'IN') return `Lot size ${i.lotSize} · 1 lot = ${i.lotSize} units`;
      const m = Format.strike(i.multiplier);
      if (i.kind === 'option') return `Multiplier ×${m} · 1 contract = ${m} shares`;
      const unit = i.multiplierUnit ?? 'points';
      return `Multiplier ×${m} · 1 contract = ${CURRENCIES[currencyOf(i)].symbol}${m} per 1.00 move (${m} ${unit})`;
    }
  }
}

function underlyingName(i) {
  return i.underlyingSymbol ?? i.productCode ?? i.symbol;
}

/** Full, unambiguous description shown on the order ticket and review screen. */
export function contractDescription(i) {
  const tz = timeZoneOf(i);
  const cur = currencyOf(i);
  const parts = [];
  switch (i.kind) {
    case 'future':
      parts.push(`${underlyingName(i)} futures · ${i.contractMonth ?? ''} contract · ${i.symbol}`);
      if (i.expiry !== undefined) parts.push(`Last trading ${Format.weekdayDay(i.expiry, tz)} ${Format.time(i.expiry, tz)}`);
      parts.push(exchangeName(i.exchange), sizeDescription(i), i.settlement === 'physical' ? 'Physically settled' : 'Cash-settled', cur);
      break;
    case 'option': {
      if (i.strike === undefined || !i.right || i.expiry === undefined) return i.symbol;
      const code = i.market === 'IN' ? ` (${indiaCode(i.right)})` : '';
      parts.push(`${underlyingName(i)} ${rightLabel(i.right).toLowerCase()} option${code}`);
      parts.push(`Strike ${CURRENCIES[cur].symbol}${Format.strike(i.strike)}`);
      parts.push(`Expires ${Format.weekdayDay(i.expiry, tz)} ${Format.time(i.expiry, tz)} (${i.isMonthlyExpiry ? 'monthly' : 'weekly'})`);
      parts.push(exchangeName(i.exchange), sizeDescription(i));
      parts.push(`${i.exerciseStyle === 'american' ? 'American' : 'European'}, ${i.settlement === 'physical' ? 'physically settled' : 'cash-settled'}`);
      parts.push(`Symbol ${i.symbol}`, cur);
      break;
    }
    default:
      parts.push(`${i.name} (${i.symbol})`, KIND_LABELS[i.kind] ?? i.kind, exchangeName(i.exchange), cur);
  }
  return parts.join(' · ');
}
