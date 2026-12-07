// Regular trading sessions and exchange holidays.
// Indian cash and F&O: 09:15–15:30 IST. US stocks/options: 09:30–16:00 ET (13:00 on early-close days).
// CME Globex (ES, NQ, CL, GC): Sunday 18:00 – Friday 17:00 ET with a daily 17:00–18:00 ET break.

import { TZ, dk, weekday, addDays, daysIn, dayAt, dayOf } from './time.js';

export const SCHEDULES = {
  nse: { id: 'nse', timeZone: TZ.india, hoursDescription: '09:15–15:30 IST, Mon–Fri', shortHours: '09:15–15:30 IST', sessionMinutes: 375 },
  usEquity: { id: 'usEquity', timeZone: TZ.newYork, hoursDescription: '09:30–16:00 ET, Mon–Fri', shortHours: '09:30–16:00 ET', sessionMinutes: 390 },
  cmeGlobex: { id: 'cmeGlobex', timeZone: TZ.newYork, hoursDescription: 'Sun 18:00 – Fri 17:00 ET (daily break 17:00–18:00)', shortHours: '18:00–17:00 ET', sessionMinutes: 1380 },
};

export function scheduleTimeZone(id) { return (SCHEDULES[id] ?? SCHEDULES.usEquity).timeZone; }

/** n-th given weekday (1 = Sunday … 7 = Saturday) of a month. */
export function nthWeekday(n, wd, year, month) {
  let day = dk(year, month, 1);
  while (weekday(day) !== wd) day = addDays(day, 1);
  return addDays(day, 7 * (n - 1));
}

export function lastWeekday(wd, year, month) {
  let day = dk(year, month, daysIn(year, month));
  while (weekday(day) !== wd) day = addDays(day, -1);
  return day;
}

/** Anonymous Gregorian algorithm. */
export function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return dk(year, month, day);
}

/** Saturday holidays are observed on Friday, Sunday holidays on Monday. */
export function observed(day) {
  const wd = weekday(day);
  if (wd === 7) return addDays(day, -1);
  if (wd === 1) return addDays(day, 1);
  return day;
}

const holidayCache = new Map();
function cached(key, build) {
  let v = holidayCache.get(key);
  if (!v) { v = build(); holidayCache.set(key, v); }
  return v;
}

export function nyseHolidays(year) {
  return cached(`nyse-${year}`, () => {
    const days = new Set();
    // New Year's Day: Sunday → Monday; Saturday → not observed (NYSE rule).
    const newYear = dk(year, 1, 1);
    if (weekday(newYear) === 1) days.add(dk(year, 1, 2)); else if (weekday(newYear) !== 7) days.add(newYear);
    days.add(nthWeekday(3, 2, year, 1));                 // Martin Luther King Jr. Day
    days.add(nthWeekday(3, 2, year, 2));                 // Washington's Birthday
    days.add(addDays(easterSunday(year), -2));          // Good Friday
    days.add(lastWeekday(2, year, 5));                   // Memorial Day
    if (year >= 2022) days.add(observed(dk(year, 6, 19))); // Juneteenth
    days.add(observed(dk(year, 7, 4)));                  // Independence Day
    days.add(nthWeekday(1, 2, year, 9));                 // Labor Day
    days.add(nthWeekday(4, 5, year, 11));                // Thanksgiving
    days.add(observed(dk(year, 12, 25)));                // Christmas
    return days;
  });
}

/** 13:00 ET closes: July 3 (a weekday that is not itself a holiday), the day after Thanksgiving, Christmas Eve. */
export function nyseEarlyCloses(year) {
  return cached(`nyse-early-${year}`, () => {
    const days = new Set();
    const holidays = nyseHolidays(year);
    const jul3 = dk(year, 7, 3);
    if (weekday(jul3) >= 2 && weekday(jul3) <= 5 && !holidays.has(jul3)) days.add(jul3);
    days.add(addDays(nthWeekday(4, 5, year, 11), 1));
    const dec24 = dk(year, 12, 24);
    if (weekday(dec24) >= 2 && weekday(dec24) <= 6 && !holidays.has(dec24)) days.add(dec24);
    return days;
  });
}

/**
 * NSE publishes its list each December and most Indian holidays follow the lunar calendar, so only fixed-date
 * national holidays are encoded: Republic Day, Maharashtra Day, Independence Day, Gandhi Jayanti, Christmas.
 */
export function nseHolidays(year) {
  return cached(`nse-${year}`, () => new Set([dk(year, 1, 26), dk(year, 5, 1), dk(year, 8, 15), dk(year, 10, 2), dk(year, 12, 25)]));
}

function yearOf(day) { return Number(day.slice(0, 4)); }

export function isHoliday(schedule, day) {
  return schedule === 'nse' ? nseHolidays(yearOf(day)).has(day) : nyseHolidays(yearOf(day)).has(day);
}

export function isTradingDay(schedule, day) {
  const wd = weekday(day);
  return wd !== 1 && wd !== 7 && !isHoliday(schedule, day);
}

export function previousTradingDay(schedule, day) {
  let d = day;
  while (!isTradingDay(schedule, d)) d = addDays(d, -1);
  return d;
}

export function nextTradingDay(schedule, day) {
  let d = addDays(day, 1);
  while (!isTradingDay(schedule, d)) d = addDays(d, 1);
  return d;
}

/** { open, close } for a trading day, or null when the exchange is shut. */
export function session(schedule, day) {
  if (!isTradingDay(schedule, day)) return null;
  const tz = scheduleTimeZone(schedule);
  if (schedule === 'nse') return { open: dayAt(day, 9, 15, tz), close: dayAt(day, 15, 30, tz) };
  if (schedule === 'usEquity') {
    const closeHour = nyseEarlyCloses(yearOf(day)).has(day) ? 13 : 16;
    return { open: dayAt(day, 9, 30, tz), close: dayAt(day, closeHour, 0, tz) };
  }
  // CME Globex: the trading day labelled `day` runs from 18:00 ET the previous evening to 17:00 ET on `day`.
  return { open: dayAt(addDays(day, -1), 18, 0, tz), close: dayAt(day, 17, 0, tz) };
}

/** { isOpen, label, nextChange } */
export function marketStatus(schedule, now) {
  const tz = scheduleTimeZone(schedule);
  const today = dayOf(now, tz);
  const candidates = schedule === 'cmeGlobex' ? [today, addDays(today, 1)] : [today];
  for (const day of candidates) {
    const s = session(schedule, day);
    if (s && now >= s.open && now < s.close) {
      const early = schedule === 'usEquity' && nyseEarlyCloses(yearOf(day)).has(day);
      return { isOpen: true, label: early ? 'Open · early close 13:00 ET' : 'Open', nextChange: s.close };
    }
  }
  let next = today;
  for (let i = 0; i < 15; i += 1) {
    const s = session(schedule, next);
    if (s && s.open > now) {
      let reason = 'Closed';
      if (isHoliday(schedule, today)) reason = 'Closed · holiday';
      else if (weekday(today) === 1 || weekday(today) === 7) reason = 'Closed · weekend';
      return { isOpen: false, label: reason, nextChange: s.open };
    }
    next = addDays(next, 1);
  }
  return { isOpen: false, label: 'Closed', nextChange: null };
}
