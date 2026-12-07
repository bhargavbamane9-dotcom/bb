import Foundation

public struct YearMonth: Hashable, Codable, Comparable, Sendable, CustomStringConvertible {
    public let year: Int
    public let month: Int

    public init(_ year: Int, _ month: Int) {
        self.year = year
        self.month = month
    }

    public init(_ day: DayKey) { self.init(day.year, day.month) }

    public static func < (lhs: YearMonth, rhs: YearMonth) -> Bool { (lhs.year, lhs.month) < (rhs.year, rhs.month) }

    public func adding(months: Int) -> YearMonth {
        let index = year * 12 + (month - 1) + months
        return YearMonth(index / 12, index % 12 + 1)
    }

    static let monthAbbrev = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    /// CME month codes F G H J K M N Q U V X Z.
    static let cmeCodes = ["F", "G", "H", "J", "K", "M", "N", "Q", "U", "V", "X", "Z"]

    /// "Mar 2027"
    public var label: String { "\(YearMonth.monthAbbrev[month - 1]) \(year)" }
    public var description: String { label }
    public var abbrev: String { YearMonth.monthAbbrev[month - 1] }
    public var cmeCode: String { YearMonth.cmeCodes[month - 1] }
}

/// How a product's expiry dates are determined.
public enum ExpiryRule: Codable, Hashable, Sendable {
    /// Last given weekday of the contract month (NSE: Tuesday, BSE: Thursday).
    case monthlyLast(weekday: Int)
    /// n-th weekday of the contract month (US equity options: 3rd Friday).
    case monthlyNth(weekday: Int, n: Int)
    /// CME equity index futures: 3rd Friday of Mar/Jun/Sep/Dec.
    case cmeQuarterly
    /// NYMEX WTI crude (CL): trading ends 3 business days before the 25th calendar day of the month *before* the
    /// contract month; if the 25th is not a business day, 4 business days before it.
    case nymexCrude
    /// COMEX gold (GC): trading ends on the third-last business day of the contract month (Feb/Apr/Jun/Aug/Oct/Dec listed here).
    case comexGold

    func includes(_ month: YearMonth) -> Bool {
        switch self {
        case .cmeQuarterly: return month.month % 3 == 0
        case .comexGold: return month.month % 2 == 0
        default: return true
        }
    }
}

public struct ContractExpiry: Hashable, Codable, Sendable, Identifiable {
    public var contractMonth: YearMonth
    public var day: DayKey
    public var date: Date
    public var isMonthly: Bool
    public var id: Date { date }
}

public enum ExpiryCalendar {
    /// Expiry day for a contract month. Holidays move the expiry to the previous trading day.
    public static func expiryDay(rule: ExpiryRule, contractMonth m: YearMonth, schedule: MarketSchedule) -> DayKey {
        switch rule {
        case .monthlyLast(let weekday):
            return schedule.previousTradingDay(onOrBefore: HolidayCalendar.lastWeekday(weekday, year: m.year, month: m.month))
        case .monthlyNth(let weekday, let n):
            return schedule.previousTradingDay(onOrBefore: HolidayCalendar.nthWeekday(n, weekday: weekday, year: m.year, month: m.month))
        case .cmeQuarterly:
            return schedule.previousTradingDay(onOrBefore: HolidayCalendar.nthWeekday(3, weekday: 6, year: m.year, month: m.month))
        case .nymexCrude:
            let prior = m.adding(months: -1)
            let the25th = DayKey(prior.year, prior.month, 25)
            var remaining = schedule.isTradingDay(the25th) ? 3 : 4
            var day = the25th
            while remaining > 0 {
                day = day.adding(days: -1)
                if schedule.isTradingDay(day) { remaining -= 1 }
            }
            return day
        case .comexGold:
            var day = DayKey(m.year, m.month, DayKey.daysIn(year: m.year, month: m.month))
            var seen = 0
            while true {
                if schedule.isTradingDay(day) {
                    seen += 1
                    if seen == 3 { return day }
                }
                day = day.adding(days: -1)
            }
        }
    }

    /// The next `count` contract-month expiries strictly after `now`.
    public static func upcoming(rule: ExpiryRule, schedule: MarketSchedule, hour: Int, minute: Int,
                                after now: Date, count: Int) -> [ContractExpiry] {
        var results: [ContractExpiry] = []
        var month = YearMonth(DayKey(now, in: schedule.timeZone))
        var guardCounter = 0
        while results.count < count && guardCounter < 60 {
            guardCounter += 1
            defer { month = month.adding(months: 1) }
            guard rule.includes(month) else { continue }
            let day = expiryDay(rule: rule, contractMonth: month, schedule: schedule)
            let date = day.date(hour: hour, minute: minute, in: schedule.timeZone)
            if date > now {
                results.append(ContractExpiry(contractMonth: month, day: day, date: date, isMonthly: true))
            }
        }
        return results
    }

    /// The next `count` weekly expiries on `weekday` (1 = Sunday … 7 = Saturday), holiday-adjusted.
    public static func upcomingWeekly(weekday: Int, schedule: MarketSchedule, hour: Int, minute: Int,
                                      after now: Date, count: Int) -> [ContractExpiry] {
        var results: [ContractExpiry] = []
        var day = DayKey(now, in: schedule.timeZone)
        while day.weekday != weekday { day = day.adding(days: 1) }
        var guardCounter = 0
        while results.count < count && guardCounter < 60 {
            guardCounter += 1
            let adjusted = schedule.previousTradingDay(onOrBefore: day)
            let date = adjusted.date(hour: hour, minute: minute, in: schedule.timeZone)
            if date > now, !results.contains(where: { $0.day == adjusted }) {
                results.append(ContractExpiry(contractMonth: YearMonth(adjusted), day: adjusted, date: date, isMonthly: false))
            }
            day = day.adding(days: 7)
        }
        return results
    }

    /// The next `count` trading days as expiries (SPY/QQQ list an expiry every trading day).
    public static func upcomingDaily(schedule: MarketSchedule, hour: Int, minute: Int, after now: Date, count: Int) -> [ContractExpiry] {
        var results: [ContractExpiry] = []
        var day = DayKey(now, in: schedule.timeZone)
        var guardCounter = 0
        while results.count < count && guardCounter < 30 {
            guardCounter += 1
            if schedule.isTradingDay(day) {
                let date = day.date(hour: hour, minute: minute, in: schedule.timeZone)
                if date > now { results.append(ContractExpiry(contractMonth: YearMonth(day), day: day, date: date, isMonthly: false)) }
            }
            day = day.adding(days: 1)
        }
        return results
    }

    /// Merges short-dated and monthly expiries, de-duplicating days and flagging the monthly ones.
    public static func merge(_ short: [ContractExpiry], monthly: [ContractExpiry]) -> [ContractExpiry] {
        var byDay: [DayKey: ContractExpiry] = [:]
        for e in short { byDay[e.day] = e }
        for e in monthly { byDay[e.day] = e }
        return byDay.values.sorted { $0.date < $1.date }
    }
}
