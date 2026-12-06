import XCTest

/// Drives the real app: search → paper limit order → fill → relaunch → position still there,
/// then futures and option orders in India and the US.
///
/// Elements are found by accessibility identifier (or by label for plain text), because SwiftUI list rows
/// merge their texts into one button whose label is the joined text.
final class TradeDeskUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    /// On failure, print and attach what was on screen so CI logs show why.
    override func record(_ issue: XCTIssue) {
        var issue = issue
        if let app, app.state == .runningForeground {
            let tree = app.debugDescription
            print("UI HIERARCHY AT FAILURE (\(issue.compactDescription)):\n\(tree)\nEND UI HIERARCHY")
            let attachment = XCTAttachment(string: tree)
            attachment.name = "UI hierarchy"
            attachment.lifetime = .keepAlways
            issue.add(attachment)
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.lifetime = .keepAlways
            issue.add(shot)
        }
        super.record(issue)
    }

    private func launch(reset: Bool) {
        app.launchArguments = ["-uiTestingCalmMarket"] + (reset ? ["-uiTestingReset"] : [])
        app.launch()
    }

    private var everything: XCUIElementQuery { app.descendants(matching: .any) }
    private func element(_ id: String) -> XCUIElement { everything[id].firstMatch }
    private func element(prefix: String) -> XCUIElement {
        everything.matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix)).firstMatch
    }
    private func label(contains text: String) -> XCUIElement {
        everything.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }
    private func button(_ id: String) -> XCUIElement { app.buttons[id].firstMatch }

    private func tap(_ e: XCUIElement, _ what: String, timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(e.waitForExistence(timeout: timeout), "Missing \(what)", file: file, line: line)
        if !e.isHittable { scrollTo(e) }
        e.tap()
    }

    private func expect(_ e: XCUIElement, _ what: String, timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(e.waitForExistence(timeout: timeout), "Missing \(what)", file: file, line: line)
    }

    /// Scrolls the current list until the element is on screen (List rows are created lazily).
    private func scrollTo(_ e: XCUIElement, maxSwipes: Int = 12) {
        var swipes = 0
        while !(e.exists && e.isHittable) && swipes < maxSwipes {
            app.swipeUp()
            swipes += 1
        }
    }

    private func back() { app.navigationBars.buttons.element(boundBy: 0).tap() }

    private func tab(_ name: String) { app.tabBars.buttons[name].tap() }

    private func selectMarket(_ text: String) {
        let picker = app.segmentedControls["marketPicker"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5), "Missing market picker")
        picker.buttons.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.tap()
    }

    /// Ticket → review (full contract description shown) → place → done.
    private func placeOrderFromTicket(limitBelowBid: Bool, file: StaticString = #filePath, line: UInt = #line) {
        if limitBelowBid {
            tap(app.segmentedControls["typePicker"].buttons["Limit"], "Limit segment", file: file, line: line)
            tap(button("limitBidMinus1"), "Bid −1% button", file: file, line: line)
        }
        tap(button("reviewOrderButton"), "Review button", file: file, line: line)
        expect(element("reviewContractDescription"), "full contract description", file: file, line: line)
        tap(button("placeOrderButton"), "Place button", file: file, line: line)
        tap(button("doneButton"), "Done button", file: file, line: line)
    }

    func testStockLimitOrderFillsAndSurvivesRelaunch() {
        launch(reset: true)
        expect(label(contains: "PAPER TRADING"), "Paper mode banner")

        // 1. Search for a stock.
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText("RELIANCE")
        tap(label(contains: "Reliance Industries"), "search result")

        // Every quote shows exchange, currency, hours and its source label.
        expect(label(contains: "NSE · INR · 09:15–15:30 IST"), "exchange · currency · hours")
        expect(label(contains: "SIMULATED"), "price source label")

        // 2. Buy limit 1% below the bid: it must rest, not fill.
        tap(button("buyButton"), "Buy")
        placeOrderFromTicket(limitBelowBid: true)
        expect(label(contains: "Buy 1 share"), "open order on the instrument")
        XCTAssertFalse(label(contains: "Average price").exists, "Not filled yet")

        // 3. Move the simulated price down; the order fills once the ask reaches the limit.
        for _ in 0..<3 { tap(button("nudgeDown1"), "Move price −1%") }
        expect(label(contains: "Average price"), "position after the fill")

        tab("Orders")
        app.segmentedControls["ordersSegment"].buttons["History"].tap()
        expect(element("order.RELIANCE.filled"), "filled order in history")

        tab("Portfolio")
        expect(element(prefix: "position.RELIANCE"), "RELIANCE position")

        // 4. Relaunch without resetting: position and order history are restored from disk.
        app.terminate()
        launch(reset: false)
        tab("Portfolio")
        expect(element(prefix: "position.RELIANCE"), "position after relaunch")
        tab("Orders")
        app.segmentedControls["ordersSegment"].buttons["History"].tap()
        expect(element("order.RELIANCE.filled"), "history after relaunch")
    }

    func testFuturesAndOptionsInBothMarkets() {
        launch(reset: true)

        // India: pick a NIFTY future by expiry and buy one lot.
        tab("Markets")
        let niftyFutures = element("futures.NIFTY")
        scrollTo(niftyFutures)
        tap(niftyFutures, "NIFTY futures")
        tap(element(prefix: "future.NIFTY"), "NIFTY contract")
        tap(button("buyButton"), "Buy")
        placeOrderFromTicket(limitBelowBid: false)
        expect(label(contains: "Average price"), "NIFTY future position")
        back(); back()

        // India: NIFTY option chain → tap a call → ticket.
        let niftyOptions = element("options.NIFTY")
        scrollTo(niftyOptions)
        tap(niftyOptions, "NIFTY options")
        expect(element(prefix: "chain.call."), "call in the chain")
        let call = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chain.call.'")).allElementsBoundByIndex.first { $0.isHittable }
        XCTAssertNotNil(call, "A call is tappable")
        call?.tap()
        placeOrderFromTicket(limitBelowBid: false)
        back()

        // US: ES future (sell) and an AAPL put (buy).
        selectMarket("US")
        let spxFutures = element("futures.SPX")
        scrollTo(spxFutures)
        tap(spxFutures, "SPX futures")
        tap(element(prefix: "future.ES"), "ES contract")
        tap(button("sellButton"), "Sell")
        placeOrderFromTicket(limitBelowBid: false)
        expect(label(contains: "Average price"), "ES position")
        back(); back()

        let aaplOptions = element("options.AAPL")
        scrollTo(aaplOptions)
        tap(aaplOptions, "AAPL options")
        expect(element(prefix: "chain.put."), "put in the chain")
        let put = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chain.put.'")).allElementsBoundByIndex.first { $0.isHittable }
        XCTAssertNotNil(put, "A put is tappable")
        put?.tap()
        placeOrderFromTicket(limitBelowBid: false)
        back()

        // Portfolio keeps USD and INR separate and lists the new positions.
        tab("Portfolio")
        expect(element(prefix: "position.NIFTY"), "NIFTY positions")
        expect(element(prefix: "position.ES"), "ES position")
        expect(element(prefix: "position.AAPL"), "AAPL option position")
        expect(label(contains: "USD paper account"), "USD account")
        expect(label(contains: "INR paper account"), "INR account")
    }
}
