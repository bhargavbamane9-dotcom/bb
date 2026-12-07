// Expiry dates for futures and options contract months.
//
// Rules: { type: 'monthlyLast', weekday } (NSE: last Tuesday, BSE: last Thursday)
//        { type: 'monthlyNth', weekday, n } (US equity options: 3rd Friday)
//        { type: 'cmeQuarterly' } (ES/NQ: 3rd Friday of Mar/Jun/Sep/Dec)
//        { type: 'nymexCrude' } (CL: 3 business days before the 25th of the prior month; 4 if the 25th is not a business day)
//        { type: 'comexGold' } (GC: third-last business day of the contract month; even months listed here)
// Holidays move an expiry to the previous trading day.

import { dk, dayOf, addDays, daysIn, dayAt, weekday, ymOfDay, ymAdd } from './time.js';
import { isTradingDay, previousTradingDay, nthWeekday, lastWeekday, scheduleTimeZone } from './schedule.js';

export function ruleIncludes(rule, m) {
  if (rule.type === 'cmeQuarterly') return m.month % 3 === 0;
  if (rule.type === 'comexGold') return m.month % 2 === 0;
  return true;
}

export function expiryDay(rule, m, schedule) {
  switch (rule.type) {
    case 'monthlyLast':
      return previousTradingDay(schedule, lastWeekday(rule.weekday, m.year, m.month));
    case 'monthlyNth':
      return previousTradingDay(schedule, nthWeekday(rule.n, rule.weekday, m.year, m.month));
    case 'cmeQuarterly':
      return previousTradingDay(schedule, nthWeekday(3, 6, m.year, m.month));
    case 'nymexCrude': {
      const prior = ymAdd(m, -1);
      const the25th = dk(prior.year, prior.month, 25);
      let remaining = isTradingDay(schedule, the25th) ? 3 : 4;
      let day = the25th;
      while (remaining > 0) {
        day = addDays(day, -1);
        if (isTradingDay(schedule, day)) remaining -= 1;
      }
      return day;
    }
    case 'comexGold': {
      let day = dk(m.year, m.month, daysIn(m.year, m.month));
      let seen = 0;
      for (;;) {
        if (isTradingDay(schedule, day)) {
          seen += 1;
          if (seen === 3) return day;
        }
        day = addDays(day, -1);
      }
    }
    default:
      throw new Error(`Unknown expiry rule ${rule.type}`);
  }
}

/** The next `count` contract-month expiries strictly after `now`. */
export function upcoming(rule, schedule, hour, minute, now, count) {
  const tz = scheduleTimeZone(schedule);
  const results = [];
  let month = ymOfDay(dayOf(now, tz));
  for (let guard = 0; results.length < count && guard < 60; guard += 1, month = ymAdd(month, 1)) {
    if (!ruleIncludes(rule, month)) continue;
    const day = expiryDay(rule, month, schedule);
    const date = dayAt(day, hour, minute, tz);
    if (date > now) results.push({ contractMonth: month, day, date, isMonthly: true });
  }
  return results;
}

/** The next `count` weekly expiries on `wd` (1 = Sunday … 7 = Saturday), holiday-adjusted. */
export function upcomingWeekly(wd, schedule, hour, minute, now, count) {
  const tz = scheduleTimeZone(schedule);
  const results = [];
  let day = dayOf(now, tz);
  while (weekday(day) !== wd) day = addDays(day, 1);
  for (let guard = 0; results.length < count && guard < 60; guard += 1) {
    const adjusted = previousTradingDay(schedule, day);
    const date = dayAt(adjusted, hour, minute, tz);
    if (date > now && !results.some((e) => e.day === adjusted)) {
      results.push({ contractMonth: ymOfDay(adjusted), day: adjusted, date, isMonthly: false });
    }
    day = addDays(day, 7);
  }
  return results;
}

/** The next `count` trading days as expiries (SPY/QQQ list an expiry every trading day). */
export function upcomingDaily(schedule, hour, minute, now, count) {
  const tz = scheduleTimeZone(schedule);
  const results = [];
  let day = dayOf(now, tz);
  for (let guard = 0; results.length < count && guard < 30; guard += 1) {
    if (isTradingDay(schedule, day)) {
      const date = dayAt(day, hour, minute, tz);
      if (date > now) results.push({ contractMonth: ymOfDay(day), day, date, isMonthly: false });
    }
    day = addDays(day, 1);
  }
  return results;
}

/** Merges short-dated and monthly expiries, de-duplicating days; monthly wins. */
export function mergeExpiries(short, monthly) {
  const byDay = new Map();
  for (const e of short) byDay.set(e.day, e);
  for (const e of monthly) byDay.set(e.day, e);
  return [...byDay.values()].sort((a, b) => a.date - b.date);
}
