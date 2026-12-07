import test from 'node:test';
import assert from 'node:assert/strict';
import { expiryDay, upcoming, upcomingWeekly } from '../src/core/expiry.js';
import { nyseHolidays, nyseEarlyCloses, marketStatus, easterSunday } from '../src/core/schedule.js';
import { dayAt } from '../src/core/time.js';
import { MONDAY_IST, catalogIST } from './helpers.mjs';

test('NSE monthly expiry is the last Tuesday, moved back for holidays', () => {
  assert.equal(expiryDay({ type: 'monthlyLast', weekday: 3 }, { year: 2026, month: 12 }, 'nse'), '2026-12-29');
  // 26 Jan 2027 is Republic Day → Monday 25 Jan.
  assert.equal(expiryDay({ type: 'monthlyLast', weekday: 3 }, { year: 2027, month: 1 }, 'nse'), '2027-01-25');
});

test('NIFTY weeklies are Tuesdays', () => {
  const e = upcomingWeekly(3, 'nse', 15, 30, MONDAY_IST, 4);
  assert.deepEqual(e.map((x) => x.day), ['2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29']);
  const merged = catalogIST.optionExpiries('NSE:NIFTY', MONDAY_IST);
  assert.equal(merged.find((x) => x.day === '2026-12-29').isMonthly, true);
  assert.equal(merged.find((x) => x.day === '2026-12-08').isMonthly, false);
});

test('US monthly options expire on the 3rd Friday', () => {
  assert.equal(expiryDay({ type: 'monthlyNth', weekday: 6, n: 3 }, { year: 2026, month: 12 }, 'usEquity'), '2026-12-18');
  assert.equal(expiryDay({ type: 'monthlyNth', weekday: 6, n: 3 }, { year: 2027, month: 3 }, 'usEquity'), '2027-03-19');
});

test('ES is quarterly; June 2027 moves to Thursday because Juneteenth falls on the 3rd Friday', () => {
  const es = upcoming({ type: 'cmeQuarterly' }, 'cmeGlobex', 9, 30, MONDAY_IST, 3);
  assert.deepEqual(es.map((x) => x.day), ['2026-12-18', '2027-03-19', '2027-06-17']);
});

test('WTI crude (CL) last trading day', () => {
  // 25 Dec 2026 is a holiday → 4 business days before it.
  assert.equal(expiryDay({ type: 'nymexCrude' }, { year: 2027, month: 1 }, 'cmeGlobex'), '2026-12-21');
  // 25 Jan 2027 is a Monday business day → 3 business days before.
  assert.equal(expiryDay({ type: 'nymexCrude' }, { year: 2027, month: 2 }, 'cmeGlobex'), '2027-01-20');
});

test('Gold (GC) expires on the third-last business day', () => {
  assert.equal(expiryDay({ type: 'comexGold' }, { year: 2027, month: 2 }, 'cmeGlobex'), '2027-02-24');
  assert.equal(expiryDay({ type: 'comexGold' }, { year: 2026, month: 12 }, 'cmeGlobex'), '2026-12-29');
});

test('NYSE holidays and early closes', () => {
  assert.equal(easterSunday(2027), '2027-03-28');
  const h2027 = nyseHolidays(2027);
  for (const d of ['2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24']) {
    assert.ok(h2027.has(d), d);
  }
  assert.ok(nyseHolidays(2022).has('2022-04-15'), 'Good Friday 2022');
  assert.ok(!nyseHolidays(2022).has('2021-12-31'), 'Saturday New Year is not observed');
  assert.ok(nyseEarlyCloses(2026).has('2026-11-27'));
  assert.ok(nyseEarlyCloses(2026).has('2026-12-24'));
});

test('Market status: open, closed, weekend, holiday, Globex overnight', () => {
  assert.equal(marketStatus('nse', MONDAY_IST).isOpen, true);
  assert.equal(marketStatus('usEquity', MONDAY_IST).isOpen, false);
  const saturday = dayAt('2026-12-12', 11, 0, 'Asia/Kolkata');
  const s = marketStatus('nse', saturday);
  assert.equal(s.label, 'Closed · weekend');
  assert.equal(s.nextChange, dayAt('2026-12-14', 9, 15, 'Asia/Kolkata'));
  assert.equal(marketStatus('usEquity', dayAt('2026-12-25', 11, 0, 'America/New_York')).label, 'Closed · holiday');
  assert.equal(marketStatus('usEquity', dayAt('2026-12-24', 12, 0, 'America/New_York')).label, 'Open · early close 13:00 ET');
  assert.equal(marketStatus('cmeGlobex', dayAt('2026-12-07', 20, 0, 'America/New_York')).isOpen, true, 'Globex evening session');
  assert.equal(marketStatus('cmeGlobex', dayAt('2026-12-07', 17, 30, 'America/New_York')).isOpen, false, 'Globex daily break');
  assert.equal(marketStatus('cmeGlobex', dayAt('2026-12-13', 18, 30, 'America/New_York')).isOpen, true, 'Sunday evening open');
  // Daylight saving: 9:30 ET is 14:30 UTC in winter and 13:30 UTC in summer.
  assert.equal(new Date(dayAt('2027-01-04', 9, 30, 'America/New_York')).toISOString(), '2027-01-04T14:30:00.000Z');
  assert.equal(new Date(dayAt('2027-07-06', 9, 30, 'America/New_York')).toISOString(), '2027-07-06T13:30:00.000Z');
});
