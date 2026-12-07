import XCTest
@testable import TradingCore

/// A fake broker that can lose the connection before or after accepting an order.
final class FakeBroker: LiveBrokerService {
    enum Failure { case none, dropBeforeReaching, dropAfterAccepting, reject, serverErrorAfterAccepting }

    var failNextPlacement: Failure = .none
    var statusLookupFails = false
    /// Orders become visible to status lookups only after this many lookups (eventual consistency).
    var lookupsBeforeVisible = 0
    var placementDelay: Duration = .zero
    private(set) var orders: [String: LiveOrderStatus] = [:]
    private(set) var placeCalls = 0
    private(set) var lookupCalls = 0
    private var nextID = 1

    func capabilities(market: Market) async throws -> BrokerCapabilities { throw BrokerError.notConfigured }
    func search(_ query: String, market: Market) async throws -> [Instrument] { [] }
    func quotes(for instruments: [Instrument], market: Market) async throws -> [Quote] { [] }
    func account(market: Market) async throws -> LiveAccountSnapshot { throw BrokerError.notConfigured }
    func cancelOrder(brokerOrderID: String, market: Market) async throws -> LiveOrderStatus { throw BrokerError.notConfigured }
    func futures(underlying: String, market: Market) async throws -> [Instrument] { [] }
    func optionChain(underlying: String, expiry: Date?, market: Market) async throws -> LiveOptionChain { throw BrokerError.notConfigured }
    func estimate(_ payload: LiveOrderPayload) async throws -> LiveOrderEstimate { throw BrokerError.notConfigured }

    func placeOrder(_ payload: LiveOrderPayload) async throws -> LiveOrderStatus {
        placeCalls += 1
        if placementDelay != .zero { try await Task.sleep(for: placementDelay) }
        let failure = failNextPlacement
        failNextPlacement = .none
        if failure == .dropBeforeReaching { throw BrokerError.transport("The network connection was lost.") }
        if failure == .reject { throw BrokerError.rejected("Insufficient funds") }
        // Broker-side idempotency on client order ID (Alpaca client_order_id / backend ledger).
        if let existing = orders[payload.clientOrderID] { return existing }
        let status = LiveOrderStatus(brokerOrderID: "B\(nextID)", clientOrderID: payload.clientOrderID, state: .open)
        nextID += 1
        orders[payload.clientOrderID] = status
        if failure == .dropAfterAccepting { throw BrokerError.transport("The request timed out.") }
        if failure == .serverErrorAfterAccepting { throw BrokerError.server(502, "Bad gateway") }
        return status
    }

    func orderStatus(clientOrderID: String, market: Market) async throws -> LiveOrderStatus? {
        lookupCalls += 1
        if statusLookupFails { throw BrokerError.transport("offline") }
        if lookupCalls <= lookupsBeforeVisible { return nil }
        return orders[clientOrderID]
    }
}

final class DuplicateOrderTests: XCTestCase {
    private func payload() -> LiveOrderPayload {
        LiveOrderPayload(request: OrderRequest(instrument: stock("AAPL", market: .us), side: .buy, type: .limit, quantity: 1, limitPrice: 270))
    }

    func testPaperEngineRejectsSecondSubmissionWithSameClientOrderID() throws {
        let reliance = stock()
        let engine = PaperTradingEngine()
        let prices = FixedPrices(now: mondayMorningIST)
        prices.set(reliance, bid: 1_545, ask: 1_545.30)
        let request = OrderRequest(instrument: reliance, side: .buy, type: .limit, quantity: 10, limitPrice: 1_500)
        let first = try engine.submit(request, quote: prices.quote(for: reliance)!, prices: prices, now: mondayMorningIST)
        XCTAssertThrowsError(try engine.submit(request, quote: prices.quote(for: reliance)!, prices: prices, now: mondayMorningIST)) { error in
            XCTAssertEqual(error as? PaperTradingError, .duplicateClientOrderID(existingOrderID: first.id))
        }
        XCTAssertEqual(engine.state.orders.count, 1)
        XCTAssertEqual(engine.reserved(.inr), 15_000, "Funds reserved only once")
    }

    func testClientOrderIDsFitBrokerLimits() {
        let ids = Set((0..<1_000).map { _ in OrderRequest.newClientOrderID() })
        XCTAssertEqual(ids.count, 1_000)
        XCTAssertTrue(ids.allSatisfy { $0.count == 20 && $0.allSatisfy { $0.isLetter || $0.isNumber } })
    }

    @MainActor
    func testDropAfterBrokerAcceptedDoesNotCreateSecondOrder() async {
        let broker = FakeBroker()
        broker.failNextPlacement = .dropAfterAccepting
        let coordinator = OrderSubmissionCoordinator(payload: payload(), service: broker, checkDelay: .zero)
        await coordinator.submit()
        guard case .submitted(let status) = coordinator.phase else { return XCTFail("\(coordinator.phase)") }
        XCTAssertEqual(status.brokerOrderID, "B1")
        XCTAssertFalse(coordinator.canSubmit)
        await coordinator.submit() // a second tap is ignored
        XCTAssertEqual(broker.placeCalls, 1)
        XCTAssertEqual(broker.orders.count, 1)
    }

    @MainActor
    func testServerErrorAfterAcceptIsReconciledNotRetried() async {
        let broker = FakeBroker()
        broker.failNextPlacement = .serverErrorAfterAccepting
        let coordinator = OrderSubmissionCoordinator(payload: payload(), service: broker, checkDelay: .zero)
        await coordinator.submit()
        guard case .submitted = coordinator.phase else { return XCTFail("\(coordinator.phase)") }
        XCTAssertEqual(broker.orders.count, 1)
    }

    @MainActor
    func testDropBeforeReachingBrokerAllowsOneSafeRetryWithSameID() async {
        let broker = FakeBroker()
        broker.failNextPlacement = .dropBeforeReaching
        let p = payload()
        let coordinator = OrderSubmissionCoordinator(payload: p, service: broker, confirmationChecks: 3, checkDelay: .zero)
        await coordinator.submit()
        XCTAssertEqual(coordinator.phase, .safeToRetry)
        XCTAssertEqual(broker.lookupCalls, 3, "Looked the order up before allowing a retry")
        await coordinator.submit()
        guard case .submitted(let status) = coordinator.phase else { return XCTFail("\(coordinator.phase)") }
        XCTAssertEqual(status.clientOrderID, p.clientOrderID, "Retry reuses the same client order ID")
        XCTAssertEqual(broker.orders.count, 1)
        XCTAssertEqual(coordinator.sendCount, 2)
    }

    @MainActor
    func testRetryBlockedWhileBrokerCannotBeReached() async {
        let broker = FakeBroker()
        broker.failNextPlacement = .dropAfterAccepting
        broker.statusLookupFails = true
        let coordinator = OrderSubmissionCoordinator(payload: payload(), service: broker, checkDelay: .zero)
        await coordinator.submit()
        guard case .outcomeUnknown = coordinator.phase else { return XCTFail("\(coordinator.phase)") }
        XCTAssertFalse(coordinator.canSubmit, "No retry until the broker answers")
        await coordinator.submit()
        XCTAssertEqual(broker.placeCalls, 1)
        broker.statusLookupFails = false
        await coordinator.reconcile()
        guard case .submitted = coordinator.phase else { return XCTFail("\(coordinator.phase)") }
        XCTAssertEqual(broker.orders.count, 1)
    }

    @MainActor
    func testSlowBrokerVisibilityIsWaitedFor() async {
        let broker = FakeBroker()
        broker.failNextPlacement = .dropAfterAccepting
        broker.lookupsBeforeVisible = 2
        let coordinator = OrderSubmissionCoordinator(payload: payload(), service: broker, confirmationChecks: 3, checkDelay: .zero)
        await coordinator.submit()
        guard case .submitted = coordinator.phase else { return XCTFail("\(coordinator.phase)") }
        XCTAssertEqual(broker.placeCalls, 1)
    }

    @MainActor
    func testDoubleTapSendsOnce() async {
        let broker = FakeBroker()
        broker.placementDelay = .milliseconds(100)
        let coordinator = OrderSubmissionCoordinator(payload: payload(), service: broker, checkDelay: .zero)
        async let first: Void = coordinator.submit()
        async let second: Void = coordinator.submit()
        _ = await (first, second)
        XCTAssertEqual(broker.placeCalls, 1)
        XCTAssertEqual(broker.orders.count, 1)
    }

    @MainActor
    func testRejectionIsFinal() async {
        let broker = FakeBroker()
        broker.failNextPlacement = .reject
        let coordinator = OrderSubmissionCoordinator(payload: payload(), service: broker, checkDelay: .zero)
        await coordinator.submit()
        guard case .rejected = coordinator.phase else { return XCTFail("\(coordinator.phase)") }
        XCTAssertFalse(coordinator.canSubmit)
        XCTAssertEqual(broker.lookupCalls, 0)
    }

    func testIndianPayloadSendsUnitsAsLotsTimesLotSize() throws {
        let catalog = InstrumentCatalog(now: mondayMorningIST)
        let fut = try XCTUnwrap(catalog.futures(forUnderlying: "NSE:NIFTY").first)
        let payload = LiveOrderPayload(request: OrderRequest(instrument: fut, side: .sell, type: .market, quantity: 3))
        XCTAssertEqual(payload.quantity, 3)
        XCTAssertEqual(payload.units, 195)
        XCTAssertNil(payload.limitPrice)
    }
}
