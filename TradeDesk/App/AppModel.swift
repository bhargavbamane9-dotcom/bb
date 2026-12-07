import Foundation
import Observation
import SwiftUI
import TradingCore

/// App-wide state: paper engine, simulator, watchlist, settings, and the Paper/Live switch.
@MainActor
@Observable
final class AppModel {
    private(set) var catalog: InstrumentCatalog
    @ObservationIgnored let simulator: MarketSimulator
    @ObservationIgnored let engine: PaperTradingEngine
    @ObservationIgnored private let store: StateStore
    @ObservationIgnored private var tickTask: Task<Void, Never>?
    @ObservationIgnored private var lastSave = Date.distantPast
    @ObservationIgnored private var dirty = false

    /// Updated every tick; views that read quotes re-render when it changes.
    private(set) var now: Date
    /// Mirror of the engine's state so SwiftUI observes changes.
    private(set) var paper: PaperAccountState
    private(set) var watchlist: [WatchlistItem]
    var settings: AppSettings {
        didSet {
            simulator.settings = settings.simulation
            engine.practiceOutsideMarketHours = settings.simulation.practiceOutsideMarketHours
            markDirty()
        }
    }
    /// Always starts in Paper. Switching to Live requires a connected broker for the market.
    var mode: TradingMode = .paper
    var toast: Toast?

    let live: LiveTradingModel

    struct Toast: Identifiable, Equatable {
        let id = UUID()
        let text: String
        let isError: Bool
    }

    var market: Market {
        get { settings.selectedMarket }
        set { settings.selectedMarket = newValue }
    }

    init(store: StateStore, seed: UInt64, calm: Bool, now: Date = Date()) {
        self.store = store
        let saved = try? store.load()
        let catalog = InstrumentCatalog(now: now)
        var settings = saved?.settings ?? AppSettings()
        if calm { settings.simulation.marketMinutesPerTick = 0.01 }
        self.catalog = catalog
        self.settings = settings
        self.simulator = MarketSimulator(catalog: catalog, now: now, seed: seed, settings: settings.simulation, snapshot: saved?.simulator)
        self.engine = PaperTradingEngine(state: saved?.paper ?? .fresh(),
                                         practiceOutsideMarketHours: settings.simulation.practiceOutsideMarketHours)
        self.paper = engine.state
        self.now = now
        self.watchlist = saved?.watchlist ?? AppModel.defaultWatchlist(catalog)
        self.live = LiveTradingModel()
        live.restore(settings: settings)
        start()
    }

    /// Reads launch arguments used by UI tests: -uiTestingReset, -uiTestingCalmMarket.
    static func launch() -> AppModel {
        let args = ProcessInfo.processInfo.arguments
        let store = FileStateStore(url: FileStateStore.defaultURL())
        if args.contains("-uiTestingReset") { try? store.reset() }
        let calm = args.contains("-uiTestingCalmMarket")
        return AppModel(store: store, seed: calm ? 7 : UInt64.random(in: 1...UInt64.max), calm: calm)
    }

    static func defaultWatchlist(_ catalog: InstrumentCatalog) -> [WatchlistItem] {
        let ids = ["NSE:NIFTY", "NSE:RELIANCE", "NSE:HDFCBANK", "NSE:INFY", "NSE:TCS",
                   "NYSEARCA:SPY", "NASDAQ:AAPL", "NASDAQ:NVDA", "NASDAQ:MSFT", "NASDAQ:TSLA"]
        return ids.compactMap { catalog.instrument(id: $0) }.map { WatchlistItem(instrument: $0, addedAt: Date()) }
    }

    // MARK: - Clock

    private func start() {
        tickTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                self?.tick()
            }
        }
    }

    func tick(at date: Date = Date()) {
        simulator.step(now: date)
        now = date
        if catalog.futures.contains(where: { $0.isExpired(at: date) }) {
            catalog = InstrumentCatalog(now: date)
        }
        let lookup = prices
        let settled = engine.settleExpired(prices: lookup, now: date)
        let fills = engine.process(prices: lookup, now: date)
        if !fills.isEmpty || !settled.isEmpty || engine.state != paper {
            paper = engine.state
            markDirty()
        }
        if let fill = fills.last {
            toast = Toast(text: "Filled: \(fill.side.label.uppercased()) \(fill.instrument.quantityDescription(fill.quantity)) \(fill.instrument.displayName) @ \(Format.price(fill.price, tick: fill.instrument.tickSize))", isError: false)
        }
        if let settlement = settled.last {
            toast = Toast(text: "Expired & settled: \(settlement.instrument.displayName) @ \(Format.price(settlement.price))", isError: false)
        }
        // Fills and settlements are saved immediately; price drift is saved periodically.
        if !fills.isEmpty || !settled.isEmpty { saveNow() }
        else if dirty && date.timeIntervalSince(lastSave) > 2 { saveNow() }
        else if date.timeIntervalSince(lastSave) > 15 { saveNow() }
    }

    private func markDirty() { dirty = true }

    func saveNow() {
        let state = PersistedState(savedAt: Date(), paper: engine.state, watchlist: watchlist, simulator: simulator.snapshot(), settings: settings)
        do {
            try store.save(state)
            dirty = false
            lastSave = Date()
        } catch {
            toast = Toast(text: "Couldn't save: \(error.localizedDescription)", isError: true)
        }
    }

    // MARK: - Prices

    var prices: SimulatorPriceLookup { SimulatorPriceLookup(simulator: simulator, now: now) }

    /// Quote for the current mode. Paper → simulator; Live → the broker's feed (nil until it arrives).
    func quote(for instrument: Instrument) -> Quote? {
        if mode == .live { return live.quotes[instrument.id] }
        return simulator.quote(for: instrument, now: now)
    }

    func underlyingQuote(for instrument: Instrument) -> Quote? {
        guard let id = instrument.underlyingID, let underlying = catalog.instrument(id: id) else { return nil }
        return quote(for: underlying)
    }

    func history(for instrument: Instrument) -> [PricePoint] {
        _ = now
        return simulator.history(for: instrument)
    }

    func marketStatus(for instrument: Instrument) -> MarketStatus { instrument.schedule.status(at: now) }

    func nudge(_ instrument: Instrument, percent: Double) {
        simulator.nudge(underlyingID: simulator.underlyingID(for: instrument), percent: percent, now: Date())
        tick()
    }

    // MARK: - Watchlist

    func isWatched(_ instrument: Instrument) -> Bool { watchlist.contains { $0.id == instrument.id } }

    func toggleWatch(_ instrument: Instrument) {
        if let index = watchlist.firstIndex(where: { $0.id == instrument.id }) {
            watchlist.remove(at: index)
        } else {
            watchlist.append(WatchlistItem(instrument: instrument, addedAt: Date()))
        }
        markDirty()
        saveNow()
    }

    func removeFromWatchlist(at offsets: IndexSet, in market: Market) {
        let items = watchlist.filter { $0.instrument.market == market }
        let ids = Set(offsets.map { items[$0].id })
        watchlist.removeAll { ids.contains($0.id) }
        saveNow()
    }

    func moveWatchlist(from source: IndexSet, to destination: Int, in market: Market) {
        var items = watchlist.filter { $0.instrument.market == market }
        items.move(fromOffsets: source, toOffset: destination)
        watchlist = watchlist.filter { $0.instrument.market != market } + items
        saveNow()
    }

    // MARK: - Paper orders

    func preview(_ request: OrderRequest) -> OrderPreview? {
        guard let quote = simulator.quote(for: request.instrument, now: now) else { return nil }
        return engine.preview(request, quote: quote, prices: prices, now: now)
    }

    /// Places a paper order. Duplicate submissions of the same ticket return the existing order.
    @discardableResult
    func placePaperOrder(_ request: OrderRequest) -> Result<Order, Error> {
        if let existing = engine.order(clientOrderID: request.clientOrderID) { return .success(existing) }
        guard let quote = simulator.quote(for: request.instrument, now: now) else { return .failure(PaperTradingError.noQuote) }
        do {
            let order = try engine.submit(request, quote: quote, prices: prices, now: Date())
            paper = engine.state
            if order.status == .filled, let price = order.fillPrice {
                toast = Toast(text: "Filled: \(order.side.label.uppercased()) \(order.instrument.quantityDescription(order.quantity)) \(order.instrument.displayName) @ \(Format.price(price, tick: order.instrument.tickSize))", isError: false)
            }
            saveNow()
            return .success(order)
        } catch {
            return .failure(error)
        }
    }

    func cancel(_ order: Order) {
        do {
            try engine.cancel(orderID: order.id, now: Date())
            paper = engine.state
            saveNow()
        } catch {
            toast = Toast(text: error.localizedDescription, isError: true)
        }
    }

    func summary(_ currency: Currency) -> AccountSummary {
        _ = now
        _ = paper
        return engine.summary(currency, prices: prices)
    }

    func resetPaperAccount() {
        engine.reset()
        paper = engine.state
        saveNow()
    }

    // MARK: - Instruments

    func optionExpiries(for underlying: Instrument) -> [ContractExpiry] {
        catalog.optionExpiries(forUnderlying: underlying.id, now: now)
    }

    func optionChain(for underlying: Instrument, expiry: ContractExpiry) -> [OptionChainRow] {
        let center = quote(for: underlying)?.last ?? simulator.quote(for: underlying, now: now)?.last ?? 0
        return catalog.optionChain(underlyingID: underlying.id, expiry: expiry, centerPrice: center, strikesEachSide: 10)
    }
}
