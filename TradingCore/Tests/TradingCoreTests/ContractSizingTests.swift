import XCTest
@testable import TradingCore

final class ContractSizingTests: XCTestCase {
    let catalog = InstrumentCatalog(now: mondayMorningIST)

    func testNiftyFutureUsesLotSize65() throws {
        let fut = try XCTUnwrap(catalog.futures(forUnderlying: "NSE:NIFTY").first)
        XCTAssertEqual(fut.lotSize, 65)
        XCTAssertEqual(fut.multiplier, 1)
        XCTAssertEqual(fut.unitsPerContract, 65)
        XCTAssertEqual(fut.symbol, "NIFTY26DECFUT")
        XCTAssertEqual(fut.quantityDescription(2), "2 lots (130 units)")
        // 2 lots at 26,100 → notional 26,100 × 130 = 33,93,000; 12% margin = 4,07,160
        XCTAssertEqual(MarginCalculator.futuresMargin(fut, price: 26_100, contracts: 2), 407_160)
    }

    func testBankNiftyAndStockLots() {
        XCTAssertEqual(catalog.futures(forUnderlying: "NSE:BANKNIFTY").first?.lotSize, 30)
        XCTAssertEqual(catalog.futures(forUnderlying: "NSE:RELIANCE").first?.lotSize, 500)
        XCTAssertEqual(catalog.futures(forUnderlying: "NSE:TCS").first?.lotSize, 175)
    }

    func testSensexLotSizeChangesWithContractMonth() throws {
        let futures = catalog.futures(forUnderlying: "BSE:SENSEX")
        let dec = try XCTUnwrap(futures.first { $0.contractMonth == "Dec 2026" })
        let jan = try XCTUnwrap(futures.first { $0.contractMonth == "Jan 2027" })
        XCTAssertEqual(dec.lotSize, 20)
        XCTAssertEqual(jan.lotSize, 25)
    }

    func testIndiaOptionPremiumUsesLot() throws {
        let expiry = try XCTUnwrap(catalog.optionExpiries(forUnderlying: "NSE:NIFTY").first)
        let row = try XCTUnwrap(catalog.optionChain(underlyingID: "NSE:NIFTY", expiry: expiry, centerPrice: 26_000).first { $0.strike == 26_000 })
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.set(row.call, bid: 99.95, ask: 100)
        prices.underlying["NSE:NIFTY"] = 26_000
        let request = OrderRequest(instrument: row.call, side: .buy, type: .market, quantity: 2)
        let preview = engine.preview(request, quote: prices.quote(for: row.call)!, prices: prices, now: mondayMorningIST)
        // 100 × 2 lots × 65 = 13,000
        XCTAssertEqual(preview.estimatedValue, 13_000)
        XCTAssertEqual(preview.premium, 13_000)
        XCTAssertEqual(preview.units, 130)
        XCTAssertEqual(preview.requirement, .premiumPayable)
    }

    func testUSOptionMultiplier100() throws {
        let expiry = try XCTUnwrap(catalog.optionExpiries(forUnderlying: "NASDAQ:AAPL").first)
        let row = try XCTUnwrap(catalog.optionChain(underlyingID: "NASDAQ:AAPL", expiry: expiry, centerPrice: 280).first { $0.strike == 280 })
        XCTAssertEqual(row.call.multiplier, 100)
        XCTAssertEqual(row.call.lotSize, 1)
        XCTAssertEqual(row.call.unitsPerContract, 100)
        XCTAssertEqual(row.call.quantityDescription(3), "3 contracts")
        XCTAssertTrue(row.call.symbol.hasPrefix("AAPL261211C00280000"), row.call.symbol)
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningET)
        prices.set(row.call, bid: 2.45, ask: 2.50)
        let preview = engine.preview(OrderRequest(instrument: row.call, side: .buy, type: .limit, quantity: 3, limitPrice: 2.5),
                                     quote: prices.quote(for: row.call)!, prices: prices, now: mondayMorningET)
        XCTAssertEqual(preview.estimatedValue, 750) // 2.50 × 3 × 100
    }

    func testESAndCLMultipliers() throws {
        let es = try XCTUnwrap(catalog.futures.first { $0.productCode == "ES" })
        XCTAssertEqual(es.symbol, "ESZ6")
        XCTAssertEqual(es.unitsPerContract, 50)
        XCTAssertEqual(MarginCalculator.futuresMargin(es, price: 6_850, contracts: 2), 50_000)
        let mes = try XCTUnwrap(catalog.futures.first { $0.productCode == "MES" })
        XCTAssertEqual(mes.unitsPerContract, 5)
        let cl = try XCTUnwrap(catalog.futures.first { $0.productCode == "CL" })
        XCTAssertEqual(cl.unitsPerContract, 1_000)
        XCTAssertEqual(cl.symbol, "CLF7")
    }

    func testUSPennyTickRule() throws {
        let expiry = try XCTUnwrap(catalog.optionExpiries(forUnderlying: "NASDAQ:AAPL").first)
        let call = try XCTUnwrap(catalog.optionChain(underlyingID: "NASDAQ:AAPL", expiry: expiry, centerPrice: 280).first).call
        XCTAssertEqual(call.tick(at: 2.99), Decimal("0.01"))
        XCTAssertEqual(call.tick(at: 3.00), Decimal("0.05"))
        let spyExpiry = try XCTUnwrap(catalog.optionExpiries(forUnderlying: "NYSEARCA:SPY").first)
        let spy = try XCTUnwrap(catalog.optionChain(underlyingID: "NYSEARCA:SPY", expiry: spyExpiry, centerPrice: 683).first).call
        XCTAssertEqual(spy.tick(at: 15), Decimal("0.01"))
    }

    func testContractDescriptionsAreUnambiguous() throws {
        let expiry = try XCTUnwrap(catalog.optionExpiries(forUnderlying: "NSE:NIFTY").first { $0.isMonthly })
        let put = try XCTUnwrap(catalog.optionChain(underlyingID: "NSE:NIFTY", expiry: expiry, centerPrice: 26_000).first { $0.strike == 25_900 }).put
        XCTAssertEqual(put.displayName, "NIFTY 29 DEC 2026 25900 PE")
        XCTAssertEqual(put.symbol, "NIFTY26DEC25900PE")
        let text = put.contractDescription
        for fragment in ["put option (PE)", "Strike ₹25900", "Tue 29 Dec 2026", "15:30:00 IST", "monthly", "NSE F&O", "Lot size 65", "European, cash-settled"] {
            XCTAssertTrue(text.contains(fragment), "Missing \(fragment) in \(text)")
        }
        let weekly = try XCTUnwrap(catalog.optionExpiries(forUnderlying: "NSE:NIFTY").first { !$0.isMonthly })
        let weeklyCall = try XCTUnwrap(catalog.optionChain(underlyingID: "NSE:NIFTY", expiry: weekly, centerPrice: 26_000).first { $0.strike == 26_000 }).call
        XCTAssertEqual(weeklyCall.symbol, "NIFTY26D0826000CE")
    }
}
