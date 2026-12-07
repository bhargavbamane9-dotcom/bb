import XCTest
@testable import TradingCore

final class PnLTests: XCTestCase {
    let catalog = InstrumentCatalog(now: mondayMorningIST)

    func testStockRoundTripRealisedPnL() throws {
        let reliance = stock()
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.set(reliance, bid: 1_499.90, ask: 1_500)
        try engine.submit(OrderRequest(instrument: reliance, side: .buy, type: .market, quantity: 10), quote: prices.quote(for: reliance)!, prices: prices, now: mondayMorningIST)
        prices.set(reliance, bid: 1_510, ask: 1_510.10)
        try engine.submit(OrderRequest(instrument: reliance, side: .buy, type: .market, quantity: 10), quote: prices.quote(for: reliance)!, prices: prices, now: mondayMorningIST)
        let pos = try XCTUnwrap(engine.position(for: reliance.id))
        XCTAssertEqual(pos.quantity, 20)
        XCTAssertEqual(pos.averagePrice, Decimal("1505.05"))
        prices.set(reliance, bid: 1_520, ask: 1_520.10, last: 1_520)
        XCTAssertEqual(engine.summary(.inr, prices: prices).unrealizedPnL, Decimal("299")) // (1520 − 1505.05) × 20

        try engine.submit(OrderRequest(instrument: reliance, side: .sell, type: .market, quantity: 15), quote: prices.quote(for: reliance)!, prices: prices, now: mondayMorningIST)
        XCTAssertEqual(engine.state.trades.last?.realizedPnL, Decimal("224.25")) // (1520 − 1505.05) × 15
        XCTAssertEqual(engine.position(for: reliance.id)?.quantity, 5)
        XCTAssertEqual(engine.position(for: reliance.id)?.averagePrice, Decimal("1505.05"), "Partial close keeps cost basis")
        // Cash: 1,000,000 − 15,000 − 15,101 + 22,800
        XCTAssertEqual(engine.state.inr.cash, Decimal("992699"))
        XCTAssertEqual(engine.state.inr.realizedPnL, Decimal("224.25"))
    }

    func testCannotShortSellStock() {
        let reliance = stock()
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.set(reliance, bid: 1_500, ask: 1_500.10)
        XCTAssertThrowsError(try engine.submit(OrderRequest(instrument: reliance, side: .sell, type: .market, quantity: 1),
                                               quote: prices.quote(for: reliance)!, prices: prices, now: mondayMorningIST)) { error in
            XCTAssertEqual(error as? PaperTradingError, .insufficientHoldings(available: 0))
        }
    }

    func testNiftyFutureLongPnLUsesLotSize() throws {
        let fut = try XCTUnwrap(catalog.futures(forUnderlying: "NSE:NIFTY").first)
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.set(fut, bid: 26_099.90, ask: 26_100)
        prices.underlying["NSE:NIFTY"] = 26_050
        try engine.submit(OrderRequest(instrument: fut, side: .buy, type: .market, quantity: 2), quote: prices.quote(for: fut)!, prices: prices, now: mondayMorningIST)
        XCTAssertEqual(engine.state.inr.cash, 1_000_000, "Futures block margin, they don't spend cash")
        XCTAssertEqual(engine.blockedMargin(.inr, prices: prices), MarginCalculator.futuresMargin(fut, price: prices.quote(for: fut)!.last, contracts: 2))

        prices.set(fut, bid: 26_200, ask: 26_200.10, last: 26_200)
        let summary = engine.summary(.inr, prices: prices)
        XCTAssertEqual(summary.unrealizedPnL, 13_000) // (26,200 − 26,100) × 2 × 65
        XCTAssertEqual(summary.equity, 1_013_000)

        try engine.submit(OrderRequest(instrument: fut, side: .sell, type: .market, quantity: 2), quote: prices.quote(for: fut)!, prices: prices, now: mondayMorningIST)
        XCTAssertEqual(engine.state.trades.last?.realizedPnL, 13_000)
        XCTAssertEqual(engine.state.inr.cash, 1_013_000)
        XCTAssertNil(engine.position(for: fut.id))
        XCTAssertEqual(engine.blockedMargin(.inr, prices: prices), 0)
    }

    func testESShortPnLUsesMultiplier50() throws {
        let es = try XCTUnwrap(catalog.futures.first { $0.productCode == "ES" })
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningET)
        prices.set(es, bid: 6_850, ask: 6_850.25)
        try engine.submit(OrderRequest(instrument: es, side: .sell, type: .market, quantity: 1), quote: prices.quote(for: es)!, prices: prices, now: mondayMorningET)
        XCTAssertEqual(engine.position(for: es.id)?.quantity, -1)
        prices.set(es, bid: 6_820, ask: 6_820.25)
        try engine.submit(OrderRequest(instrument: es, side: .buy, type: .market, quantity: 1), quote: prices.quote(for: es)!, prices: prices, now: mondayMorningET)
        XCTAssertEqual(engine.state.trades.last?.realizedPnL, Decimal("1487.5")) // (6850 − 6820.25) × 50
        XCTAssertEqual(engine.state.usd.cash, Decimal("101487.5"))
        XCTAssertEqual(engine.state.inr.cash, 1_000_000, "INR account untouched by US trades")
    }

    func testFlippingAFuturesPosition() throws {
        let es = try XCTUnwrap(catalog.futures.first { $0.productCode == "MES" })
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningET)
        prices.set(es, bid: 6_850, ask: 6_850)
        try engine.submit(OrderRequest(instrument: es, side: .buy, type: .market, quantity: 2), quote: prices.quote(for: es)!, prices: prices, now: mondayMorningET)
        prices.set(es, bid: 6_860, ask: 6_860)
        try engine.submit(OrderRequest(instrument: es, side: .sell, type: .market, quantity: 5), quote: prices.quote(for: es)!, prices: prices, now: mondayMorningET)
        XCTAssertEqual(engine.state.trades.last?.realizedPnL, 100) // 10 points × 2 × $5
        let pos = try XCTUnwrap(engine.position(for: es.id))
        XCTAssertEqual(pos.quantity, -3)
        XCTAssertEqual(pos.averagePrice, 6_860, "Remaining short opened at the fill price")
    }

    func testLongOptionPremiumAndPnL() throws {
        let expiry = try XCTUnwrap(catalog.optionExpiries(forUnderlying: "NASDAQ:AAPL").first)
        let call = try XCTUnwrap(catalog.optionChain(underlyingID: "NASDAQ:AAPL", expiry: expiry, centerPrice: 280).first { $0.strike == 280 }).call
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningET)
        prices.set(call, bid: 3.40, ask: 3.50)
        prices.underlying["NASDAQ:AAPL"] = 278
        try engine.submit(OrderRequest(instrument: call, side: .buy, type: .market, quantity: 2), quote: prices.quote(for: call)!, prices: prices, now: mondayMorningET)
        XCTAssertEqual(engine.state.usd.cash, 99_300) // 3.50 × 2 × 100 premium paid
        prices.set(call, bid: 4.10, ask: 4.20, last: 4.15)
        XCTAssertEqual(engine.summary(.usd, prices: prices).unrealizedPnL, 130) // (4.15 − 3.50) × 200
        try engine.submit(OrderRequest(instrument: call, side: .sell, type: .market, quantity: 2), quote: prices.quote(for: call)!, prices: prices, now: mondayMorningET)
        XCTAssertEqual(engine.state.trades.last?.realizedPnL, 120) // (4.10 − 3.50) × 200
        XCTAssertEqual(engine.state.usd.cash, 100_120)
    }

    func testShortOptionPnLAndMargin() throws {
        let expiry = try XCTUnwrap(catalog.optionExpiries(forUnderlying: "NSE:NIFTY").first { $0.isMonthly })
        let call = try XCTUnwrap(catalog.optionChain(underlyingID: "NSE:NIFTY", expiry: expiry, centerPrice: 26_000).first { $0.strike == 26_500 }).call
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.set(call, bid: 100, ask: 100.50)
        prices.underlying["NSE:NIFTY"] = 26_000
        try engine.submit(OrderRequest(instrument: call, side: .sell, type: .market, quantity: 1), quote: prices.quote(for: call)!, prices: prices, now: mondayMorningIST)
        XCTAssertEqual(engine.state.inr.cash, 1_006_500, "Premium received: 100 × 65")
        XCTAssertEqual(engine.blockedMargin(.inr, prices: prices), 202_800) // 26,000 × 65 × 12%
        prices.set(call, bid: 79.50, ask: 80, last: 80)
        let summary = engine.summary(.inr, prices: prices)
        XCTAssertEqual(summary.unrealizedPnL, 1_300) // (80 − 100) × −1 × 65
        XCTAssertEqual(summary.equity, 1_001_300)
    }

    func testExpirySettlesOptionsAtIntrinsic() throws {
        let expiry = try XCTUnwrap(catalog.optionExpiries(forUnderlying: "NSE:NIFTY").first)
        let chain = catalog.optionChain(underlyingID: "NSE:NIFTY", expiry: expiry, centerPrice: 26_000)
        let call = try XCTUnwrap(chain.first { $0.strike == 26_000 }).call
        let put = try XCTUnwrap(chain.first { $0.strike == 26_000 }).put
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.underlying["NSE:NIFTY"] = 26_000
        prices.set(call, bid: 120, ask: 120)
        prices.set(put, bid: 110, ask: 110)
        try engine.submit(OrderRequest(instrument: call, side: .buy, type: .market, quantity: 1), quote: prices.quote(for: call)!, prices: prices, now: mondayMorningIST)
        try engine.submit(OrderRequest(instrument: put, side: .buy, type: .market, quantity: 1), quote: prices.quote(for: put)!, prices: prices, now: mondayMorningIST)

        let afterExpiry = expiry.date.addingTimeInterval(60)
        prices.underlying["NSE:NIFTY"] = 26_150
        let trades = engine.settleExpired(prices: prices, now: afterExpiry)
        XCTAssertEqual(trades.count, 2)
        XCTAssertEqual(trades.first { $0.instrument.id == call.id }?.price, 150)
        XCTAssertEqual(trades.first { $0.instrument.id == put.id }?.price, 0)
        XCTAssertTrue(engine.state.positions.isEmpty)
        // Paid 230 × 65 = 14,950; received 150 × 65 = 9,750 → −5,200
        XCTAssertEqual(engine.state.inr.realizedPnL, -5_200)
        XCTAssertEqual(engine.state.inr.cash, 994_800)
    }

    func testInsufficientFundsIsRejectedUpFront() throws {
        let fut = try XCTUnwrap(catalog.futures(forUnderlying: "NSE:BANKNIFTY").first)
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.set(fut, bid: 59_400, ask: 59_400.20)
        // 59,400 × 30 × 12% ≈ 2.14 lakh per lot; 5 lots ≈ 10.7 lakh > 10 lakh.
        XCTAssertThrowsError(try engine.submit(OrderRequest(instrument: fut, side: .buy, type: .market, quantity: 5),
                                               quote: prices.quote(for: fut)!, prices: prices, now: mondayMorningIST)) { error in
            guard case .insufficientFunds = error as? PaperTradingError else { return XCTFail("\(error)") }
        }
        XCTAssertTrue(engine.state.orders.isEmpty)
    }
}
