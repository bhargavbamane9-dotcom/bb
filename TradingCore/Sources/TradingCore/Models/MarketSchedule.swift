import Foundation

/// A calendar day in an exchange's own time zone.
public struct DayKey: Hashable, Codable, Comparable, Sendable, CustomStringConvertible {
    public let year: Int
    public let month: Int
    public let day: Int

    public init(_ year: Int, _ month: Int, _ day: Int) {
        self.year = year
        self.month = month
        self.day = day
    }

    public init(_ date: Date, in timeZone: TimeZone) {
        let c = Calendar.gregorian(timeZone).dateComponents([.year, .month, .day], from: date)
        self.init(c.year!, c.month!, c.day!)
    }

    public static func < (lhs: DayKey, rhs: DayKey) -> Bool {
        (lhs.year, lhs.month, lhs.day) < (rhs.year, rhs.month, rhs.day)
    }

    public var description: String { String(format: "%04d-%02d-%02d", year, month, day) }

    /// 1 = Sunday … 7 = Saturday.
    public var weekday: Int {
        let cal = Calendar.gregorian(.gmt)
        return cal.component(.weekday, from: cal.date(from: DateComponents(year: year, month: month, day: day))!)
    }

    public func adding(days: Int) -> DayKey {
        let cal = Calendar.gregorian(.gmt)
        let date = cal.date(from: DateComponents(year: year, month: month, day: day))!
        return DayKey(cal.date(byAdding: .day, value: days, to: date)!, in: .gmt)
    }

    public static func daysIn(year: Int, month: Int) -> Int {
        let cal = Calendar.gregorian(.gmt)
        let date = cal.date(from: DateComponents(year: year, month: month, day: 1))!
        return cal.range(of: .day, in: .month, for: date)!.count
    }

    public func date(hour: Int, minute: Int, in timeZone: TimeZone) -> Date {
        Calendar.gregorian(timeZone).date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
    }
}

public extension TimeZone {
    static let gmt = TimeZone(identifier: "GMT")!
}

public extension Calendar {
    static func gregorian(_ timeZone: TimeZone) -> Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        return cal
    }
}

public struct MarketStatus: Equatable, Sendable {
    public var isOpen: Bool
    public var label: String
    public var nextChange: Date?
}

/// Regular trading sessions. Indian cash and F&O: 09:15–15:30 IST. US stocks/options: 09:30–16:00 ET.
/// CME Globex (ES, NQ, CL, GC): Sunday 18:00 – Friday 17:00 ET with a daily 17:00–18:00 ET maintenance break.
public enum MarketSchedule: String, Codable, Hashable, Sendable {
    case nse
    case usEquity
    case cmeGlobex

    public var timeZone: TimeZone { self == .nse ? .india : .newYork }

    public var hoursDescription: String {
        switch self {
        case .nse: return "09:15–15:30 IST, Mon–Fri"
        case .usEquity: return "09:30–16:00 ET, Mon–Fri"
        case .cmeGlobex: return "Sun 18:00 – Fri 17:00 ET (daily break 17:00–18:00)"
        }
    }

    public var shortHours: String {
        switch self {
        case .nse: return "09:15–15:30 IST"
        case .usEquity: return "09:30–16:00 ET"
        case .cmeGlobex: return "18:00–17:00 ET"
        }
    }

    public func isHoliday(_ day: DayKey) -> Bool {
        switch self {
        case .nse: return HolidayCalendar.nseHolidays(year: day.year).contains(day)
        case .usEquity, .cmeGlobex: return HolidayCalendar.nyseHolidays(year: day.year).contains(day)
        }
    }

    public func isTradingDay(_ day: DayKey) -> Bool {
        let wd = day.weekday
        return wd != 1 && wd != 7 && !isHoliday(day)
    }

    public func previousTradingDay(onOrBefore day: DayKey) -> DayKey {
        var d = day
        while !isTradingDay(d) { d = d.adding(days: -1) }
        return d
    }

    public func nextTradingDay(after day: DayKey) -> DayKey {
        var d = day.adding(days: 1)
        while !isTradingDay(d) { d = d.adding(days: 1) }
        return d
    }

    /// Session (open, close) for a trading day, or nil when the exchange is shut. Handles NYSE 13:00 early closes.
    public func session(on day: DayKey) -> (open: Date, close: Date)? {
        guard isTradingDay(day) else { return nil }
        let tz = timeZone
        switch self {
        case .nse:
            return (day.date(hour: 9, minute: 15, in: tz), day.date(hour: 15, minute: 30, in: tz))
        case .usEquity:
            let closeHour = HolidayCalendar.nyseEarlyCloses(year: day.year).contains(day) ? 13 : 16
            return (day.date(hour: 9, minute: 30, in: tz), day.date(hour: closeHour, minute: 0, in: tz))
        case .cmeGlobex:
            // The trading day labelled `day` runs from 18:00 ET the previous evening to 17:00 ET on `day`.
            let prev = day.adding(days: -1)
            return (prev.date(hour: 18, minute: 0, in: tz), day.date(hour: 17, minute: 0, in: tz))
        }
    }

    public func status(at now: Date) -> MarketStatus {
        let today = DayKey(now, in: timeZone)
        // For Globex, the session that is open at 20:00 on day D belongs to trading day D+1.
        let candidates = self == .cmeGlobex ? [today, today.adding(days: 1)] : [today]
        for day in candidates {
            if let s = session(on: day), now >= s.open, now < s.close {
                let early = self == .usEquity && HolidayCalendar.nyseEarlyCloses(year: day.year).contains(day)
                return MarketStatus(isOpen: true, label: early ? "Open · early close 13:00 ET" : "Open", nextChange: s.close)
            }
        }
        var next = today
        for _ in 0..<15 {
            if let s = session(on: next), s.open > now {
                let reason: String
                if isHoliday(today) { reason = "Closed · holiday" }
                else if today.weekday == 1 || today.weekday == 7 { reason = "Closed · weekend" }
                else { reason = "Closed" }
                return MarketStatus(isOpen: false, label: reason, nextChange: s.open)
            }
            next = next.adding(days: 1)
        }
        return MarketStatus(isOpen: false, label: "Closed", nextChange: nil)
    }
}

/// Exchange holidays. NYSE rules are computed exactly (including Good Friday and weekend observance).
/// NSE publishes its list each December and most Indian holidays follow the lunar calendar, so only fixed-date
/// national holidays are encoded here; live mode always uses expiry dates from the broker's instrument master.
public enum HolidayCalendar {
    public static func nyseHolidays(year: Int) -> Set<DayKey> {
        var days = Set<DayKey>()
        // New Year's Day: Sunday → Monday; Saturday → not observed (NYSE rule).
        let newYear = DayKey(year, 1, 1)
        if newYear.weekday == 1 { days.insert(DayKey(year, 1, 2)) } else if newYear.weekday != 7 { days.insert(newYear) }
        days.insert(nthWeekday(3, weekday: 2, year: year, month: 1))   // MLK Day
        days.insert(nthWeekday(3, weekday: 2, year: year, month: 2))   // Washington's Birthday
        days.insert(easterSunday(year: year).adding(days: -2))          // Good Friday
        days.insert(lastWeekday(2, year: year, month: 5))               // Memorial Day
        if year >= 2022 { days.insert(observed(DayKey(year, 6, 19))) }  // Juneteenth
        days.insert(observed(DayKey(year, 7, 4)))                       // Independence Day
        days.insert(nthWeekday(1, weekday: 2, year: year, month: 9))   // Labor Day
        days.insert(nthWeekday(4, weekday: 5, year: year, month: 11))  // Thanksgiving
        days.insert(observed(DayKey(year, 12, 25)))                     // Christmas
        return days
    }

    /// 13:00 ET closes: July 3 (when a weekday and not itself the observed holiday), day after Thanksgiving, Christmas Eve.
    public static func nyseEarlyCloses(year: Int) -> Set<DayKey> {
        var days = Set<DayKey>()
        let holidays = nyseHolidays(year: year)
        let jul3 = DayKey(year, 7, 3)
        if (2...5).contains(jul3.weekday), !holidays.contains(jul3) { days.insert(jul3) }
        days.insert(nthWeekday(4, weekday: 5, year: year, month: 11).adding(days: 1))
        let dec24 = DayKey(year, 12, 24)
        if (2...6).contains(dec24.weekday), !holidays.contains(dec24) { days.insert(dec24) }
        return days
    }

    public static func nseHolidays(year: Int) -> Set<DayKey> {
        // Republic Day, Maharashtra Day, Independence Day, Gandhi Jayanti, Christmas.
        Set([DayKey(year, 1, 26), DayKey(year, 5, 1), DayKey(year, 8, 15), DayKey(year, 10, 2), DayKey(year, 12, 25)])
    }

    /// Saturday holidays are observed on Friday, Sunday holidays on Monday.
    static func observed(_ day: DayKey) -> DayKey {
        switch day.weekday {
        case 7: return day.adding(days: -1)
        case 1: return day.adding(days: 1)
        default: return day
        }
    }

    /// n-th given weekday (1 = Sunday … 7 = Saturday) of a month.
    public static func nthWeekday(_ n: Int, weekday: Int, year: Int, month: Int) -> DayKey {
        var day = DayKey(year, month, 1)
        while day.weekday != weekday { day = day.adding(days: 1) }
        return day.adding(days: 7 * (n - 1))
    }

    public static func lastWeekday(_ weekday: Int, year: Int, month: Int) -> DayKey {
        var day = DayKey(year, month, DayKey.daysIn(year: year, month: month))
        while day.weekday != weekday { day = day.adding(days: -1) }
        return day
    }

    /// Anonymous Gregorian algorithm.
    public static func easterSunday(year: Int) -> DayKey {
        let a = year % 19, b = year / 100, c = year % 100
        let d = b / 4, e = b % 4, f = (b + 8) / 25, g = (b - f + 1) / 3
        let h = (19 * a + b - d - g + 15) % 30
        let i = c / 4, k = c % 4
        let l = (32 + 2 * e + 2 * i - h - k) % 7
        let m = (a + 11 * h + 22 * l) / 451
        let month = (h + l - 7 * m + 114) / 31
        let day = ((h + l - 7 * m + 114) % 31) + 1
        return DayKey(year, month, day)
    }
}
