// Calendar days in an exchange's own time zone ("YYYY-MM-DD" strings, which sort correctly), and conversion
// between exchange wall-clock times and absolute timestamps (milliseconds since 1970 UTC).

export const TZ = { india: 'Asia/Kolkata', newYork: 'America/New_York' };

const formatters = new Map();
function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Wall-clock fields of `ms` in time zone `tz`. */
export function zonedParts(ms, tz) {
  const out = {};
  for (const p of formatter(tz).formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  if (out.hour === 24) out.hour = 0;
  return out;
}

function offsetAt(ms, tz) {
  const base = Math.floor(ms / 1000) * 1000;
  const p = zonedParts(base, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - base;
}

/** Absolute time of a wall-clock time in `tz` (handles daylight-saving changes). */
export function zonedTime(year, month, day, hour, minute, tz) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = offsetAt(guess, tz);
  let t = guess - first;
  const second = offsetAt(t, tz);
  if (second !== first) t = guess - second;
  return t;
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function dk(year, month, day) {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

export function parseDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  return { year: y, month: m, day: d };
}

export function dayOf(ms, tz) {
  const p = zonedParts(ms, tz);
  return dk(p.year, p.month, p.day);
}

/** 1 = Sunday … 7 = Saturday. */
export function weekday(day) {
  const { year, month, day: d } = parseDay(day);
  return new Date(Date.UTC(year, month - 1, d)).getUTCDay() + 1;
}

export function addDays(day, n) {
  const { year, month, day: d } = parseDay(day);
  const t = new Date(Date.UTC(year, month - 1, d + n));
  return dk(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function daysIn(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function dayAt(day, hour, minute, tz) {
  const { year, month, day: d } = parseDay(day);
  return zonedTime(year, month, d, hour, minute, tz);
}

// Year-months: { year, month }.
export const MONTH_ABBREV = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const CME_CODES = ['F', 'G', 'H', 'J', 'K', 'M', 'N', 'Q', 'U', 'V', 'X', 'Z'];

export function ym(year, month) { return { year, month }; }
export function ymOfDay(day) { const p = parseDay(day); return { year: p.year, month: p.month }; }
export function ymAdd(m, n) {
  const index = m.year * 12 + (m.month - 1) + n;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}
export function ymCompare(a, b) { return a.year - b.year || a.month - b.month; }
/** "Mar 2027" */
export function ymLabel(m) { return `${MONTH_ABBREV[m.month - 1]} ${m.year}`; }
export function ymAbbrev(m) { return MONTH_ABBREV[m.month - 1]; }
export function ymCmeCode(m) { return CME_CODES[m.month - 1]; }
