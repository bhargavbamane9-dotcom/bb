import Foundation

/// Formatting helpers. All money is shown in the instrument's own currency; INR uses Indian digit grouping.
public enum Format {
    public static func money(_ value: Decimal, _ currency: Currency, fractionDigits: Int = 2) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.locale = Locale(identifier: currency.localeIdentifier)
        formatter.currencyCode = currency.rawValue
        formatter.currencySymbol = currency.symbol
        formatter.minimumFractionDigits = fractionDigits
        formatter.maximumFractionDigits = fractionDigits
        return formatter.string(from: NSDecimalNumber(decimal: value)) ?? "\(currency.symbol)\(value)"
    }

    /// Signed money, e.g. "+₹1,250.00" / "-$32.10".
    public static func signedMoney(_ value: Decimal, _ currency: Currency) -> String {
        let body = money(value < 0 ? -value : value, currency)
        if value > 0 { return "+" + body }
        if value < 0 { return "-" + body }
        return body
    }

    /// Price with as many decimals as the tick needs (0.05 → 2, 0.25 → 2, 0.1 → 2, 1 → 2).
    public static func price(_ value: Decimal, tick: Decimal = 0.01) -> String {
        let digits = max(2, decimalPlaces(of: tick))
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.usesGroupingSeparator = true
        formatter.groupingSeparator = ","
        formatter.groupingSize = 3
        formatter.minimumFractionDigits = digits
        formatter.maximumFractionDigits = digits
        return formatter.string(from: NSDecimalNumber(decimal: value)) ?? "\(value)"
    }

    public static func percent(_ value: Double) -> String {
        String(format: "%@%.2f%%", value > 0 ? "+" : "", value)
    }

    /// Strike without trailing zeros: 26000, 252.5.
    public static func strike(_ value: Decimal) -> String {
        let number = NSDecimalNumber(decimal: value)
        if value == value.rounded(scale: 0) { return number.stringValue }
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.minimumFractionDigits = 0
        formatter.maximumFractionDigits = 3
        return formatter.string(from: number) ?? number.stringValue
    }

    public static func decimalPlaces(of value: Decimal) -> Int {
        var places = 0
        var v = value
        while v != v.rounded(scale: 0, mode: .down) && places < 8 {
            v *= 10
            places += 1
        }
        return places
    }

    /// "29 Dec 2026"
    public static func day(_ date: Date, in timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "d MMM yyyy"
        return formatter.string(from: date)
    }

    /// "Tue 29 Dec 2026"
    public static func weekdayDay(_ date: Date, in timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "EEE d MMM yyyy"
        return formatter.string(from: date)
    }

    /// "14:32:05 IST"
    public static func time(_ date: Date, in timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "HH:mm:ss"
        return formatter.string(from: date) + " " + timeZone.shortLabel
    }

    /// "6 Dec 14:32:05 IST"
    public static func timestamp(_ date: Date, in timeZone: TimeZone) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "d MMM HH:mm:ss"
        return formatter.string(from: date) + " " + timeZone.shortLabel
    }
}

public extension TimeZone {
    /// Stable label (IST / ET) instead of the platform's localized abbreviation (e.g. "GMT+5:30").
    var shortLabel: String {
        switch identifier {
        case "Asia/Kolkata": return "IST"
        case "America/New_York": return "ET"
        case "America/Chicago": return "CT"
        default: return abbreviation() ?? identifier
        }
    }

    static let india = TimeZone(identifier: "Asia/Kolkata")!
    static let newYork = TimeZone(identifier: "America/New_York")!
}
