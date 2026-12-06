import Foundation

/// Sample instruments for paper trading.
///
/// Contract specifications (lot sizes, multipliers, tick sizes, expiry rules) follow the exchanges' published specs as of
/// Dec 2026; starting prices are illustrative and are NOT real market data. Before trading live, the app uses the
/// broker's instrument master instead of this table.
public struct SampleData: Sendable {
    public var underlyings: [UnderlyingSpec]
    public var futures: [FuturesSpec]
    public var options: [OptionsSpec]

    // Weekday numbers: 1 Sun, 2 Mon, 3 Tue, 4 Wed, 5 Thu, 6 Fri, 7 Sat.
    static let tuesday = 3, thursday = 5, friday = 6

    public static let standard: SampleData = {
        var u: [UnderlyingSpec] = []
        var f: [FuturesSpec] = []
        var o: [OptionsSpec] = []

        // MARK: India
        func indiaIndex(_ symbol: String, _ name: String, _ exchange: Exchange, _ price: Double, _ vol: Double) {
            u.append(UnderlyingSpec(symbol: symbol, name: name, market: .india, exchange: exchange, kind: .index,
                                    schedule: .nse, tickSize: 0.05, samplePrice: price, volatility: vol))
        }
        func indiaStock(_ symbol: String, _ name: String, _ price: Double, _ vol: Double) {
            u.append(UnderlyingSpec(symbol: symbol, name: name, market: .india, exchange: .nse, kind: .stock,
                                    schedule: .nse, tickSize: 0.05, samplePrice: price, volatility: vol))
        }
        indiaIndex("NIFTY", "NIFTY 50", .nse, 26_050, 0.13)
        indiaIndex("BANKNIFTY", "NIFTY Bank", .nse, 59_200, 0.15)
        indiaIndex("SENSEX", "BSE Sensex", .bse, 85_400, 0.13)
        indiaStock("RELIANCE", "Reliance Industries", 1_545, 0.24)
        indiaStock("TCS", "Tata Consultancy Services", 3_180, 0.22)
        indiaStock("HDFCBANK", "HDFC Bank", 1_005, 0.20)
        indiaStock("INFY", "Infosys", 1_610, 0.25)
        indiaStock("ICICIBANK", "ICICI Bank", 1_395, 0.22)
        indiaStock("SBIN", "State Bank of India", 960, 0.26)

        // Index F&O: NSE monthly expiry = last Tuesday; NIFTY weeklies every Tuesday; BANKNIFTY monthly only (weeklies
        // discontinued Nov 2024); SENSEX weeklies on Thursday, monthly = last Thursday. Lot sizes: NIFTY 65, BANKNIFTY 30
        // (from Jan 2026 series), SENSEX 20 → 25 from Jan 2027.
        // Margins are estimates: ~12% of notional for index futures/short index options, ~20% for single stocks.
        func indiaIndexFO(_ root: String, _ exchange: Exchange, _ underlying: String, lot: LotSizeRule, futTick: Decimal,
                          strike: Decimal, weekly: Int?, monthlyWeekday: Int) {
            f.append(FuturesSpec(root: root, name: "\(root) Futures", underlyingID: underlying, exchange: exchange,
                                 schedule: .nse, rule: .monthlyLast(weekday: monthlyWeekday), expiryHour: 15,
                                 expiryMinute: 30, contractsListed: 3, lotSize: lot, multiplier: 1, multiplierUnit: nil,
                                 tickSize: futTick, settlement: .cash, margin: .percentOfNotional(0.12), carryRate: 0.065,
                                 symbolStyle: .india))
            o.append(OptionsSpec(root: root, underlyingID: underlying, exchange: exchange, schedule: .nse,
                                 weeklyWeekday: weekly, dailyExpiries: false, monthlyRule: .monthlyLast(weekday: monthlyWeekday),
                                 shortDatedCount: weekly == nil ? 0 : 4, monthlyCount: 3, expiryHour: 15, expiryMinute: 30,
                                 strikeInterval: strike, lotSize: lot, multiplier: 1, tickSize: 0.05, tickSizeBelow3: nil,
                                 exerciseStyle: .european, settlement: .cash, margin: .percentOfUnderlying(0.12),
                                 symbolStyle: .india))
        }
        indiaIndexFO("NIFTY", .nfo, "NSE:NIFTY", lot: .fixed(65), futTick: 0.10, strike: 50, weekly: tuesday, monthlyWeekday: tuesday)
        indiaIndexFO("BANKNIFTY", .nfo, "NSE:BANKNIFTY", lot: .fixed(30), futTick: 0.20, strike: 100, weekly: nil, monthlyWeekday: tuesday)
        indiaIndexFO("SENSEX", .bfo, "BSE:SENSEX", lot: .changesFrom(YearMonth(2027, 1), before: 20, after: 25),
                     futTick: 0.20, strike: 100, weekly: thursday, monthlyWeekday: thursday)

        // Stock F&O: monthly only, physically settled at expiry.
        let stockLots: [(String, Int, Decimal)] = [
            ("RELIANCE", 500, 20), ("TCS", 175, 20), ("HDFCBANK", 550, 10),
            ("INFY", 400, 20), ("ICICIBANK", 700, 10), ("SBIN", 750, 10),
        ]
        for (symbol, lot, strike) in stockLots {
            let id = "NSE:\(symbol)"
            f.append(FuturesSpec(root: symbol, name: "\(symbol) Futures", underlyingID: id, exchange: .nfo, schedule: .nse,
                                 rule: .monthlyLast(weekday: tuesday), expiryHour: 15, expiryMinute: 30, contractsListed: 3,
                                 lotSize: .fixed(lot), multiplier: 1, multiplierUnit: nil, tickSize: 0.05,
                                 settlement: .physical, margin: .percentOfNotional(0.20), carryRate: 0.065, symbolStyle: .india))
            o.append(OptionsSpec(root: symbol, underlyingID: id, exchange: .nfo, schedule: .nse, weeklyWeekday: nil,
                                 dailyExpiries: false, monthlyRule: .monthlyLast(weekday: tuesday), shortDatedCount: 0,
                                 monthlyCount: 3, expiryHour: 15, expiryMinute: 30, strikeInterval: strike, lotSize: .fixed(lot),
                                 multiplier: 1, tickSize: 0.05, tickSizeBelow3: nil, exerciseStyle: .european,
                                 settlement: .physical, margin: .percentOfUnderlying(0.20), symbolStyle: .india))
        }

        // MARK: United States
        func usIndex(_ symbol: String, _ name: String, _ exchange: Exchange, _ schedule: MarketSchedule, _ price: Double, _ vol: Double) {
            u.append(UnderlyingSpec(symbol: symbol, name: name, market: .us, exchange: exchange, kind: .index,
                                    schedule: schedule, tickSize: 0.01, samplePrice: price, volatility: vol))
        }
        func usStock(_ symbol: String, _ name: String, _ exchange: Exchange, _ kind: InstrumentKind, _ price: Double, _ vol: Double) {
            u.append(UnderlyingSpec(symbol: symbol, name: name, market: .us, exchange: exchange, kind: kind,
                                    schedule: .usEquity, tickSize: 0.01, samplePrice: price, volatility: vol))
        }
        usIndex("SPX", "S&P 500 Index", .cboe, .usEquity, 6_850, 0.15)
        usIndex("NDX", "Nasdaq-100 Index", .nasdaq, .usEquity, 25_300, 0.18)
        usIndex("WTI", "WTI Crude Oil (reference)", .nymex, .cmeGlobex, 61.50, 0.32)
        usIndex("GOLD", "Gold (reference)", .comex, .cmeGlobex, 4_250, 0.18)
        usStock("AAPL", "Apple Inc.", .nasdaq, .stock, 278, 0.26)
        usStock("MSFT", "Microsoft Corp.", .nasdaq, .stock, 485, 0.24)
        usStock("NVDA", "NVIDIA Corp.", .nasdaq, .stock, 182, 0.45)
        usStock("AMZN", "Amazon.com Inc.", .nasdaq, .stock, 232, 0.32)
        usStock("GOOGL", "Alphabet Inc. Class A", .nasdaq, .stock, 305, 0.30)
        usStock("META", "Meta Platforms Inc.", .nasdaq, .stock, 660, 0.35)
        usStock("TSLA", "Tesla Inc.", .nasdaq, .stock, 430, 0.55)
        usStock("SPY", "SPDR S&P 500 ETF Trust", .arca, .etf, 683, 0.15)
        usStock("QQQ", "Invesco QQQ Trust", .nasdaq, .etf, 615, 0.19)

        // CME Group futures. Initial margins are approximate per-contract figures (exchange margins change often).
        func cme(_ root: String, _ name: String, _ underlying: String, _ exchange: Exchange, rule: ExpiryRule, hour: Int,
                 minute: Int, listed: Int, multiplier: Decimal, unit: String, tick: Decimal, settlement: Settlement,
                 margin: Decimal, carry: Double) {
            f.append(FuturesSpec(root: root, name: name, underlyingID: underlying, exchange: exchange, schedule: .cmeGlobex,
                                 rule: rule, expiryHour: hour, expiryMinute: minute, contractsListed: listed, lotSize: .fixed(1),
                                 multiplier: multiplier, multiplierUnit: unit, tickSize: tick, settlement: settlement,
                                 margin: .fixedPerContract(margin), carryRate: carry, symbolStyle: .us))
        }
        // ES/NQ: final settlement at the open (09:30 ET) on the 3rd Friday of Mar/Jun/Sep/Dec.
        cme("ES", "E-mini S&P 500", "CBOE:SPX", .cme, rule: .cmeQuarterly, hour: 9, minute: 30, listed: 3, multiplier: 50,
            unit: "× S&P 500 index", tick: 0.25, settlement: .cash, margin: 25_000, carry: 0.028)
        cme("MES", "Micro E-mini S&P 500", "CBOE:SPX", .cme, rule: .cmeQuarterly, hour: 9, minute: 30, listed: 3, multiplier: 5,
            unit: "× S&P 500 index", tick: 0.25, settlement: .cash, margin: 2_500, carry: 0.028)
        cme("NQ", "E-mini Nasdaq-100", "NASDAQ:NDX", .cme, rule: .cmeQuarterly, hour: 9, minute: 30, listed: 3, multiplier: 20,
            unit: "× Nasdaq-100 index", tick: 0.25, settlement: .cash, margin: 40_000, carry: 0.032)
        cme("MNQ", "Micro E-mini Nasdaq-100", "NASDAQ:NDX", .cme, rule: .cmeQuarterly, hour: 9, minute: 30, listed: 3, multiplier: 2,
            unit: "× Nasdaq-100 index", tick: 0.25, settlement: .cash, margin: 4_000, carry: 0.032)
        cme("CL", "WTI Crude Oil", "NYMEX:WTI", .nymex, rule: .nymexCrude, hour: 14, minute: 30, listed: 4, multiplier: 1_000,
            unit: "barrels", tick: 0.01, settlement: .physical, margin: 15_000, carry: 0.02)
        cme("GC", "Gold", "COMEX:GOLD", .comex, rule: .comexGold, hour: 13, minute: 30, listed: 3, multiplier: 100,
            unit: "troy ounces", tick: 0.10, settlement: .physical, margin: 36_000, carry: 0.04)

        // US equity options: weeklies every Friday, standard monthly = 3rd Friday, ×100, American, physically settled.
        // Penny Interval Program: SPY/QQQ trade in $0.01 at all prices; others $0.01 under $3, $0.05 at $3 and above.
        let usOptionables: [(String, Exchange, Decimal, Bool)] = [
            ("AAPL", .nasdaq, 5, false), ("MSFT", .nasdaq, 5, false), ("NVDA", .nasdaq, 2.5, false),
            ("AMZN", .nasdaq, 2.5, false), ("GOOGL", .nasdaq, 5, false), ("META", .nasdaq, 5, false),
            ("TSLA", .nasdaq, 5, false), ("SPY", .arca, 1, true), ("QQQ", .nasdaq, 1, true),
        ]
        for (symbol, exchange, strike, allPenny) in usOptionables {
            o.append(OptionsSpec(root: symbol, underlyingID: "\(exchange.rawValue):\(symbol)", exchange: .opra,
                                 schedule: .usEquity, weeklyWeekday: allPenny ? nil : friday, dailyExpiries: allPenny,
                                 monthlyRule: .monthlyNth(weekday: friday, n: 3), shortDatedCount: allPenny ? 5 : 4,
                                 monthlyCount: 3, expiryHour: 16, expiryMinute: 0, strikeInterval: strike, lotSize: .fixed(1),
                                 multiplier: 100, tickSize: allPenny ? 0.01 : 0.05, tickSizeBelow3: allPenny ? nil : 0.01,
                                 exerciseStyle: .american, settlement: .physical, margin: .regT, symbolStyle: .us))
        }
        return SampleData(underlyings: u, futures: f, options: o)
    }()
}
