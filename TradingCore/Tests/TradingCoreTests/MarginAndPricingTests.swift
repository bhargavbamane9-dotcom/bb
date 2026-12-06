import XCTest
@testable import TradingCore

final class MarginAndPricingTests: XCTestCase {
    let catalog = InstrumentCatalog(now: mondayMorningET)

    private func aapl(_ strike: Decimal, _ right: OptionRight) throws -> Instrument {
        let expiry = try XCTUnwrap(catalog.optionExpiries(forUnderlying: "NASDAQ:AAPL").first { $0.isMonthly })
        let row = try XCTUnwrap(catalog.optionChain(underlyingID: "NASDAQ:AAPL", expiry: expiry, centerPrice: strike).first { $0.strike == strike })
        return right == .call ? row.call : row.put
    }

    func testRegTNakedCall() throws {
        // OTM call: premium 2 + max(20% × 280 − 20 OTM, 10% × 280) = 2 + max(36, 28) = 38 → × 100
        let call = try aapl(300, .call)
        XCTAssertEqual(MarginCalculator.shortOptionMargin(call, optionPrice: 2, underlyingPrice: 280, contracts: 1), 3_800)
        // Deep OTM: 0.5 + max(56 − 80, 28) = 28.5
        let far = try aapl(360, .call)
        XCTAssertEqual(MarginCalculator.shortOptionMargin(far, optionPrice: 0.5, underlyingPrice: 280, contracts: 2), 5_700)
    }

    func testRegTNakedPut() throws {
        // OTM put K=260, S=280: 1.5 + max(56 − 20, 26) = 37.5 → × 100
        let put = try aapl(260, .put)
        XCTAssertEqual(MarginCalculator.shortOptionMargin(put, optionPrice: 1.5, underlyingPrice: 280, contracts: 1), 3_750)
    }

    func testPutCallParity() {
        let s = 26_000.0, k = 26_100.0, t = 30.0 / 365, r = 0.065, v = 0.14
        let c = BlackScholes.price(.call, spot: s, strike: k, years: t, rate: r, volatility: v)
        let p = BlackScholes.price(.put, spot: s, strike: k, years: t, rate: r, volatility: v)
        XCTAssertEqual(c - p, s - k * exp(-r * t), accuracy: 1e-6)
    }

    func testSimulatedOptionsTrackUnderlyingAndStayOnTick() throws {
        let sim = MarketSimulator(catalog: catalog, now: mondayMorningET, seed: 1)
        let call = try aapl(280, .call)
        sim.setPrice(underlyingID: "NASDAQ:AAPL", price: 280, now: mondayMorningET)
        let atm = try XCTUnwrap(sim.quote(for: call, now: mondayMorningET))
        sim.setPrice(underlyingID: "NASDAQ:AAPL", price: 290, now: mondayMorningET)
        let itm = try XCTUnwrap(sim.quote(for: call, now: mondayMorningET))
        XCTAssertGreaterThan(itm.last, atm.last)
        XCTAssertGreaterThanOrEqual(itm.last, 10, "At least intrinsic value")
        for q in [atm, itm] {
            XCTAssertLessThan(q.bid, q.ask)
            XCTAssertTrue(q.bid.isMultiple(ofTick: call.tick(at: q.bid)), "\(q.bid)")
            XCTAssertTrue(q.ask.isMultiple(ofTick: call.tick(at: q.ask)), "\(q.ask)")
            XCTAssertEqual(q.source, .simulated)
        }
    }

    func testFuturesPriceIncludesCarry() throws {
        let sim = MarketSimulator(catalog: catalog, now: mondayMorningET, seed: 1)
        let futures = catalog.futures(forUnderlying: "CBOE:SPX").filter { $0.productCode == "ES" }
        sim.setPrice(underlyingID: "CBOE:SPX", price: 6_850, now: mondayMorningET)
        let prices = futures.compactMap { sim.quote(for: $0, now: mondayMorningET)?.last }
        XCTAssertEqual(prices.count, 3)
        XCTAssertEqual(prices, prices.sorted(), "Later expiries price higher with positive carry")
        XCTAssertTrue(prices.allSatisfy { $0.isMultiple(ofTick: 0.25) })
    }

    func testSimulatorIsDeterministic() {
        let a = MarketSimulator(catalog: catalog, now: mondayMorningET, seed: 99)
        let b = MarketSimulator(catalog: catalog, now: mondayMorningET, seed: 99)
        for i in 1...50 {
            let t = mondayMorningET.addingTimeInterval(Double(i))
            a.step(now: t)
            b.step(now: t)
        }
        XCTAssertEqual(a.snapshot(), b.snapshot())
    }
}
