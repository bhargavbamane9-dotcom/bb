import XCTest

/// Drives the real app: search → paper limit order → fill → relaunch → position still there,
/// then futures and option orders in India and the US.
final class TradeDeskUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    private func launch(reset: Bool) {
        app.launchArguments = ["-uiTestingCalmMarket"] + (reset ? ["-uiTestingReset"] : [])
        app.launch()
    }

    private func button(_ id: String) -> XCUIElement { app.buttons[id].firstMatch }

    private func text(_ predicate: String, _ args: CVarArg...) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: predicate, argumentArray: args)).firstMatch
    }

    private func tap(_ e: XCUIElement, _ what: String, timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(e.waitForExistence(timeout: timeout), "Missing \(what)", file: file, line: line)
        e.tap()
    }

    /// Scrolls a list until the element is on screen.
    private func scrollTo(_ e: XCUIElement, maxSwipes: Int = 10) {
        var swipes = 0
        while !(e.exists && e.isHittable) && swipes < maxSwipes {
            app.swipeUp()
            swipes += 1
        }
    }

    private func back() { app.navigationBars.buttons.element(boundBy: 0).tap() }

    private func tab(_ name: String) { app.tabBars.buttons[name].tap() }

    private func selectMarket(_ label: String) {
        let picker = app.segmentedControls["marketPicker"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        picker.buttons.matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch.tap()
    }

    /// Ticket → review (full contract description shown) → place → done.
    private func placeOrderFromTicket(limitBelowBid: Bool, file: StaticString = #filePath, line: UInt = #line) {
        if limitBelowBid {
            tap(app.segmentedControls["typePicker"].buttons["Limit"], "Limit segment", file: file, line: line)
            tap(button("limitBidMinus1"), "Bid −1% button", file: file, line: line)
        }
        tap(button("reviewOrderButton"), "Review button", file: file, line: line)
        XCTAssertTrue(app.staticTexts["reviewContractDescription"].waitForExistence(timeout: 5), file: file, line: line)
        tap(button("placeOrderButton"), "Place button", file: file, line: line)
        tap(button("doneButton"), "Done button", file: file, line: line)
    }

    func testStockLimitOrderFillsAndSurvivesRelaunch() {
        launch(reset: true)
        XCTAssertTrue(text("label BEGINSWITH %@", "PAPER TRADING").waitForExistence(timeout: 10), "Paper mode is clearly labelled")

        // 1. Search for a stock.
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText("RELIANCE")
        tap(app.staticTexts["Reliance Industries"].firstMatch, "search result")

        // Every quote shows exchange, currency, hours and its source label.
        XCTAssertTrue(text("label BEGINSWITH %@", "NSE · INR · 09:15–15:30 IST").waitForExistence(timeout: 5))
        XCTAssertTrue(text("label BEGINSWITH %@", "SIMULATED").exists)

        // 2. Buy limit 1% below the bid: it must rest, not fill.
        tap(button("buyButton"), "Buy")
        placeOrderFromTicket(limitBelowBid: true)
        XCTAssertTrue(text("label BEGINSWITH %@", "Buy 1 share @").waitForExistence(timeout: 5), "Open order shown on the instrument")
        XCTAssertFalse(app.staticTexts["Average price"].exists, "Not filled yet")

        // 3. Move the simulated price down; the order fills once the ask reaches the limit.
        for _ in 0..<3 { tap(button("nudgeDown1"), "Move price −1%") }
        XCTAssertTrue(app.staticTexts["Average price"].waitForExistence(timeout: 10), "Order filled into a position")

        tab("Orders")
        app.segmentedControls["ordersSegment"].buttons["History"].tap()
        XCTAssertTrue(text("label BEGINSWITH %@", "Filled @").waitForExistence(timeout: 5))

        tab("Portfolio")
        XCTAssertTrue(app.staticTexts["RELIANCE"].waitForExistence(timeout: 5))

        // 4. Relaunch without resetting: position and order history are restored from disk.
        app.terminate()
        launch(reset: false)
        tab("Portfolio")
        XCTAssertTrue(app.staticTexts["RELIANCE"].waitForExistence(timeout: 10), "Position survives relaunch")
        tab("Orders")
        app.segmentedControls["ordersSegment"].buttons["History"].tap()
        XCTAssertTrue(text("label BEGINSWITH %@", "Filled @").waitForExistence(timeout: 5), "History survives relaunch")
    }

    func testFuturesAndOptionsInBothMarkets() {
        launch(reset: true)

        // India: pick a NIFTY future by expiry and buy one lot.
        tab("Markets")
        let niftyFutures = app.staticTexts["NIFTY futures"]
        scrollTo(niftyFutures)
        tap(niftyFutures, "NIFTY futures")
        tap(text("label BEGINSWITH %@ AND label ENDSWITH %@", "NIFTY ", " FUT"), "NIFTY contract")
        tap(button("buyButton"), "Buy")
        placeOrderFromTicket(limitBelowBid: false)
        XCTAssertTrue(app.staticTexts["Average price"].waitForExistence(timeout: 5))
        back(); back()

        // India: NIFTY option chain → tap a call → ticket.
        let niftyOptions = app.staticTexts["NIFTY options"]
        scrollTo(niftyOptions)
        tap(niftyOptions, "NIFTY options")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chain.call.'")).firstMatch.waitForExistence(timeout: 5))
        let call = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chain.call.'")).allElementsBoundByIndex.first { $0.isHittable }
        XCTAssertNotNil(call, "A call is tappable")
        call?.tap()
        placeOrderFromTicket(limitBelowBid: false)
        back()

        // US: ES future (sell) and an AAPL put (buy).
        selectMarket("US")
        let spxFutures = app.staticTexts["SPX futures"]
        scrollTo(spxFutures)
        tap(spxFutures, "SPX futures")
        tap(text("label BEGINSWITH %@", "ES "), "ES contract")
        tap(button("sellButton"), "Sell")
        placeOrderFromTicket(limitBelowBid: false)
        back(); back()

        let aaplOptions = app.staticTexts["AAPL options"]
        scrollTo(aaplOptions)
        tap(aaplOptions, "AAPL options")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chain.put.'")).firstMatch.waitForExistence(timeout: 5))
        let put = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chain.put.'")).allElementsBoundByIndex.first { $0.isHittable }
        XCTAssertNotNil(put, "A put is tappable")
        put?.tap()
        placeOrderFromTicket(limitBelowBid: false)
        back()

        // Portfolio keeps USD and INR separate and lists the new positions.
        tab("Portfolio")
        XCTAssertTrue(text("label BEGINSWITH %@", "ES ").waitForExistence(timeout: 5), "ES position")
        XCTAssertTrue(text("label BEGINSWITH %@", "AAPL ").exists, "AAPL option position")
        XCTAssertTrue(text("label CONTAINS[c] %@", "USD paper account").exists)
        XCTAssertTrue(text("label CONTAINS[c] %@", "INR paper account").exists)
    }
}
