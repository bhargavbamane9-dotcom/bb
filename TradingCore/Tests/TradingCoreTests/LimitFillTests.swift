import XCTest
@testable import TradingCore

final class LimitFillTests: XCTestCase {
    func testBuyLimitNeverFillsAboveLimit() {
        var rng = SeededRandom(seed: 7)
        for _ in 0..<20_000 {
            let mid = Decimal(fromDouble: 100 + rng.nextGaussian() * 5, scale: 2)
            let spread = Decimal(fromDouble: rng.nextUnit() * 0.5, scale: 2)
            let limit = Decimal(fromDouble: 100 + rng.nextGaussian() * 5, scale: 2)
            if let price = FillRules.executionPrice(side: .buy, type: .limit, limitPrice: limit, bid: mid - spread, ask: mid + spread) {
                XCTAssertLessThanOrEqual(price, limit)
                XCTAssertEqual(price, mid + spread, "Buy limit fills at the ask")
            } else {
                XCTAssertGreaterThan(mid + spread, limit, "Buy limit must fill whenever ask ≤ limit")
            }
        }
    }

    func testSellLimitNeverFillsBelowLimit() {
        var rng = SeededRandom(seed: 11)
        for _ in 0..<20_000 {
            let mid = Decimal(fromDouble: 100 + rng.nextGaussian() * 5, scale: 2)
            let spread = Decimal(fromDouble: rng.nextUnit() * 0.5, scale: 2)
            let limit = Decimal(fromDouble: 100 + rng.nextGaussian() * 5, scale: 2)
            if let price = FillRules.executionPrice(side: .sell, type: .limit, limitPrice: limit, bid: mid - spread, ask: mid + spread) {
                XCTAssertGreaterThanOrEqual(price, limit)
            } else {
                XCTAssertLessThan(mid - spread, limit)
            }
        }
    }

    func testMarketOrdersCrossTheSpread() {
        XCTAssertEqual(FillRules.executionPrice(side: .buy, type: .market, limitPrice: nil, bid: 99, ask: 101), 101)
        XCTAssertEqual(FillRules.executionPrice(side: .sell, type: .market, limitPrice: nil, bid: 99, ask: 101), 99)
        XCTAssertNil(FillRules.executionPrice(side: .buy, type: .market, limitPrice: nil, bid: 0, ask: 0))
    }

    func testMarketableLimitGetsTheBetterPrice() {
        XCTAssertEqual(FillRules.executionPrice(side: .buy, type: .limit, limitPrice: 105, bid: 99, ask: 101), 101)
        XCTAssertEqual(FillRules.executionPrice(side: .sell, type: .limit, limitPrice: 95, bid: 99, ask: 101), 99)
    }

    func testRestingBuyLimitFillsOnlyWhenAskReachesLimit() throws {
        let reliance = stock()
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.set(reliance, bid: 1_545, ask: 1_545.30)
        let order = try engine.submit(OrderRequest(instrument: reliance, side: .buy, type: .limit, quantity: 10, limitPrice: 1_540),
                                      quote: prices.quote(for: reliance)!, prices: prices, now: mondayMorningIST)
        XCTAssertEqual(order.status, .pending)
        XCTAssertEqual(order.reservedFunds, 15_400, "Limit price × quantity is reserved")

        prices.set(reliance, bid: 1_540, ask: 1_540.05) // ask still above limit
        XCTAssertTrue(engine.process(prices: prices, now: mondayMorningIST).isEmpty)

        prices.set(reliance, bid: 1_538.50, ask: 1_538.80) // ask below limit → fill at ask
        let trades = engine.process(prices: prices, now: mondayMorningIST)
        XCTAssertEqual(trades.count, 1)
        XCTAssertEqual(trades.first?.price, Decimal("1538.80"))
        XCTAssertEqual(engine.state.orders.first?.status, .filled)
        XCTAssertEqual(engine.reserved(.inr), 0)
    }

    func testRestingSellLimitFillsOnlyWhenBidReachesLimit() throws {
        let aapl = stock("AAPL", market: .us)
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningET)
        prices.set(aapl, bid: 277.99, ask: 278.01)
        try engine.submit(OrderRequest(instrument: aapl, side: .buy, type: .market, quantity: 5), quote: prices.quote(for: aapl)!, prices: prices, now: mondayMorningET)
        try engine.submit(OrderRequest(instrument: aapl, side: .sell, type: .limit, quantity: 5, limitPrice: 280),
                          quote: prices.quote(for: aapl)!, prices: prices, now: mondayMorningET)
        prices.set(aapl, bid: 279.99, ask: 280.01)
        XCTAssertTrue(engine.process(prices: prices, now: mondayMorningET).isEmpty)
        prices.set(aapl, bid: 280.10, ask: 280.12)
        let trades = engine.process(prices: prices, now: mondayMorningET)
        XCTAssertEqual(trades.first?.price, Decimal("280.10"))
        XCTAssertGreaterThanOrEqual(trades.first!.price, 280)
    }

    func testLimitMustBeOnTick() {
        let reliance = stock()
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.set(reliance, bid: 1_545, ask: 1_545.30)
        XCTAssertThrowsError(try engine.submit(OrderRequest(instrument: reliance, side: .buy, type: .limit, quantity: 1, limitPrice: 1_540.03),
                                               quote: prices.quote(for: reliance)!, prices: prices, now: mondayMorningIST))
    }

    func testCancelReleasesReservedFunds() throws {
        let reliance = stock()
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.set(reliance, bid: 1_545, ask: 1_545.30)
        let order = try engine.submit(OrderRequest(instrument: reliance, side: .buy, type: .limit, quantity: 100, limitPrice: 1_500),
                                      quote: prices.quote(for: reliance)!, prices: prices, now: mondayMorningIST)
        XCTAssertEqual(engine.available(.inr, prices: prices), 1_000_000 - 150_000)
        try engine.cancel(orderID: order.id, now: mondayMorningIST)
        XCTAssertEqual(engine.available(.inr, prices: prices), 1_000_000)
        XCTAssertThrowsError(try engine.cancel(orderID: order.id, now: mondayMorningIST))
        prices.set(reliance, bid: 1_400, ask: 1_400.10)
        XCTAssertTrue(engine.process(prices: prices, now: mondayMorningIST).isEmpty, "Cancelled orders never fill")
    }

    func testOrdersWaitForMarketHoursWhenPracticeModeIsOff() throws {
        let reliance = stock()
        let engine = PaperTradingEngine(practiceOutsideMarketHours: false)
        let prices = FixedPrices(now: mondayMorningET) // NSE closed at 11:00 ET (21:30 IST)
        prices.set(reliance, bid: 1_545, ask: 1_545.30)
        let order = try engine.submit(OrderRequest(instrument: reliance, side: .buy, type: .market, quantity: 1),
                                      quote: prices.quote(for: reliance)!, prices: prices, now: mondayMorningET)
        XCTAssertEqual(order.status, .pending)
        XCTAssertTrue(engine.process(prices: prices, now: mondayMorningET).isEmpty)
        let nextMorning = DayKey(2026, 12, 8).date(hour: 9, minute: 20, in: .india)
        XCTAssertEqual(engine.process(prices: prices, now: nextMorning).count, 1)
    }
}
