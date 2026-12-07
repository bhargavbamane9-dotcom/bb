// Display formatting. Money is always shown in the instrument's own currency; INR uses Indian digit grouping.

import { round, decimalPlaces } from './decimal.js';
import { zonedParts, MONTH_ABBREV, dk, weekday } from './time.js';
import { CURRENCIES } from './market.js';

const numberFormats = new Map();
function nf(locale, digits) {
  const key = `${locale}|${digits}`;
  let f = numberFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: true });
    numberFormats.set(key, f);
  }
  return f;
}

/** "₹10,00,000.00", "$1,250.50", "-₹12.30" */
export function money(value, currency, digits = 2) {
  const c = CURRENCIES[currency] ?? CURRENCIES.USD;
  const v = round(value ?? 0, digits);
  return `${v < 0 ? '-' : ''}${c.symbol}${nf(c.locale, digits).format(Math.abs(v))}`;
}

/** "+₹1,250.00" / "-$32.10" */
export function signedMoney(value, currency) {
  const v = round(value ?? 0, 2);
  const body = money(Math.abs(v), currency);
  return v > 0 ? `+${body}` : v < 0 ? `-${body}` : body;
}

/** Price with as many decimals as the tick needs (at least 2), US-style grouping: "26,050.10". */
export function price(value, tick = 0.01) {
  const digits = Math.max(2, decimalPlaces(tick));
  const v = round(value ?? 0, digits);
  return `${v < 0 ? '-' : ''}${nf('en-US', digits).format(Math.abs(v))}`;
}

/** "+0.82%" */
export function percent(value) {
  return `${value > 0 ? '+' : ''}${(value ?? 0).toFixed(2)}%`;
}

/** Strike without trailing zeros: 26000, 252.5. */
export function strike(value) {
  const v = round(value, 3);
  return Number.isInteger(v) ? String(v) : String(v);
}

export function integer(value) {
  return nf('en-US', 0).format(value);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');

export function tzLabel(tz) {
  if (tz === 'Asia/Kolkata') return 'IST';
  if (tz === 'America/New_York') return 'ET';
  if (tz === 'America/Chicago') return 'CT';
  return tz;
}

/** "29 Dec 2026" */
export function day(ms, tz) {
  const p = zonedParts(ms, tz);
  return `${p.day} ${MONTH_ABBREV[p.month - 1]} ${p.year}`;
}

/** "Tue 29 Dec 2026" */
export function weekdayDay(ms, tz) {
  const p = zonedParts(ms, tz);
  return `${WEEKDAYS[weekday(dk(p.year, p.month, p.day)) - 1]} ${p.day} ${MONTH_ABBREV[p.month - 1]} ${p.year}`;
}

/** "14:32:05 IST" */
export function time(ms, tz) {
  const p = zonedParts(ms, tz);
  return `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)} ${tzLabel(tz)}`;
}

/** "6 Dec 14:32:05 IST" */
export function timestamp(ms, tz) {
  const p = zonedParts(ms, tz);
  return `${p.day} ${MONTH_ABBREV[p.month - 1]} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)} ${tzLabel(tz)}`;
}

/** "14:32" in the computer's own time zone. */
export function localClock(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
