import XCTest
@testable import TradingCore

final class CalendarTests: XCTestCase {
    func testNSEMonthlyExpiryIsLastTuesdayHolidayAdjusted() {
        XCTAssertEqual(ExpiryCalendar.expiryDay(rule: .monthlyLast(weekday: 3), contractMonth: YearMonth(2026, 12), schedule: .nse), DayKey(2026, 12, 29))
        // 26 Jan 2027 (last Tuesday) is Republic Day → expiry moves to Monday 25 Jan.
        XCTAssertEqual(ExpiryCalendar.expiryDay(rule: .monthlyLast(weekday: 3), contractMonth: YearMonth(2027, 1), schedule: .nse), DayKey(2027, 1, 25))
    }

    func testNiftyWeekliesAreTuesdays() {
        let expiries = ExpiryCalendar.upcomingWeekly(weekday: 3, schedule: .nse, hour: 15, minute: 30, after: mondayMorningIST, count: 4)
        XCTAssertEqual(expiries.map(\.day), [DayKey(2026, 12, 8), DayKey(2026, 12, 15), DayKey(2026, 12, 22), DayKey(2026, 12, 29)])
    }

    func testUSMonthlyIsThirdFriday() {
        XCTAssertEqual(ExpiryCalendar.expiryDay(rule: .monthlyNth(weekday: 6, n: 3), contractMonth: YearMonth(2026, 12), schedule: .usEquity), DayKey(2026, 12, 18))
        // Good Friday 2027 is 26 March; the March 2027 3rd Friday is the 19th (unaffected).
        XCTAssertEqual(ExpiryCalendar.expiryDay(rule: .monthlyNth(weekday: 6, n: 3), contractMonth: YearMonth(2027, 3), schedule: .usEquity), DayKey(2027, 3, 19))
    }

    func testESQuarterly() {
        let es = ExpiryCalendar.upcoming(rule: .cmeQuarterly, schedule: .cmeGlobex, hour: 9, minute: 30, after: mondayMorningET, count: 3)
        // Jun 2027: Juneteenth (Sat 19 Jun) is observed Fri 18 Jun, so expiry moves to the preceding business day.
        XCTAssertEqual(es.map(\.day), [DayKey(2026, 12, 18), DayKey(2027, 3, 19), DayKey(2027, 6, 17)])
    }

    func testCrudeOilLastTradingDay() {
        // CLF7: 25 Dec 2026 is a holiday → 4 business days before → Mon 21 Dec 2026.
        XCTAssertEqual(ExpiryCalendar.expiryDay(rule: .nymexCrude, contractMonth: YearMonth(2027, 1), schedule: .cmeGlobex), DayKey(2026, 12, 21))
        // CLG7: 25 Jan 2027 is a Monday → 3 business days before → Wed 20 Jan 2027.
        XCTAssertEqual(ExpiryCalendar.expiryDay(rule: .nymexCrude, contractMonth: YearMonth(2027, 2), schedule: .cmeGlobex), DayKey(2027, 1, 20))
    }

    func testGoldThirdLastBusinessDay() {
        // Feb 2027: last business days 26 (Fri), 25, 24 → 24 Feb.
        XCTAssertEqual(ExpiryCalendar.expiryDay(rule: .comexGold, contractMonth: YearMonth(2027, 2), schedule: .cmeGlobex), DayKey(2027, 2, 24))
    }

    func testNYSEHolidays() {
        let h2026 = HolidayCalendar.nyseHolidays(year: 2026)
        XCTAssertTrue(h2026.contains(DayKey(2026, 4, 3)), "Good Friday")
        XCTAssertTrue(h2026.contains(DayKey(2026, 7, 3)), "July 4 is a Saturday → observed Friday")
        XCTAssertTrue(h2026.contains(DayKey(2026, 11, 26)), "Thanksgiving")
        XCTAssertTrue(h2026.contains(DayKey(2026, 12, 25)))
        XCTAssertTrue(HolidayCalendar.nyseHolidays(year: 2027).contains(DayKey(2027, 12, 24)), "Christmas on Saturday → Friday")
        XCTAssertFalse(HolidayCalendar.nyseHolidays(year: 2022).contains(DayKey(2021, 12, 31)))
        XCTAssertTrue(HolidayCalendar.nyseEarlyCloses(year: 2026).contains(DayKey(2026, 11, 27)))
        XCTAssertFalse(HolidayCalendar.nyseEarlyCloses(year: 2026).contains(DayKey(2026, 7, 3)), "Jul 3 2026 is a full holiday")
    }

    func testMarketStatus() {
        XCTAssertTrue(MarketSchedule.nse.status(at: mondayMorningIST).isOpen)
        XCTAssertFalse(MarketSchedule.usEquity.status(at: mondayMorningIST).isOpen)
        XCTAssertTrue(MarketSchedule.usEquity.status(at: mondayMorningET).isOpen)
        let saturday = DayKey(2026, 12, 12).date(hour: 11, minute: 0, in: .india)
        let status = MarketSchedule.nse.status(at: saturday)
        XCTAssertEqual(status.label, "Closed · weekend")
        XCTAssertEqual(status.nextChange, DayKey(2026, 12, 14).date(hour: 9, minute: 15, in: .india))
        // Day after Thanksgiving: closes at 13:00 ET.
        let blackFriday = DayKey(2026, 11, 27)
        XCTAssertTrue(MarketSchedule.usEquity.status(at: blackFriday.date(hour: 12, minute: 59, in: .newYork)).isOpen)
        XCTAssertFalse(MarketSchedule.usEquity.status(at: blackFriday.date(hour: 13, minute: 1, in: .newYork)).isOpen)
        // CME Globex: open Sunday evening, closed during the 17:00–18:00 ET break.
        XCTAssertTrue(MarketSchedule.cmeGlobex.status(at: DayKey(2026, 12, 6).date(hour: 19, minute: 0, in: .newYork)).isOpen)
        XCTAssertFalse(MarketSchedule.cmeGlobex.status(at: DayKey(2026, 12, 7).date(hour: 17, minute: 30, in: .newYork)).isOpen)
        XCTAssertFalse(MarketSchedule.cmeGlobex.status(at: DayKey(2026, 12, 12).date(hour: 12, minute: 0, in: .newYork)).isOpen)
    }
}
