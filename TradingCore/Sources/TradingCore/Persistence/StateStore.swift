import Foundation

public struct WatchlistItem: Codable, Hashable, Identifiable, Sendable {
    public var instrument: Instrument
    public var addedAt: Date
    public var id: String { instrument.id }

    public init(instrument: Instrument, addedAt: Date) {
        self.instrument = instrument
        self.addedAt = addedAt
    }
}

/// Non-secret live-trading configuration. The app token for the backend lives in the Keychain, never here.
public struct BrokerSelection: Codable, Hashable, Sendable {
    public var broker: BrokerID
    public var backendURL: String

    public init(broker: BrokerID, backendURL: String) {
        self.broker = broker
        self.backendURL = backendURL
    }
}

public struct AppSettings: Codable, Hashable, Sendable {
    public var selectedMarket: Market
    public var simulation: SimulationSettings
    public var brokerIndia: BrokerSelection?
    public var brokerUS: BrokerSelection?

    public init(selectedMarket: Market = .india, simulation: SimulationSettings = .init(),
                brokerIndia: BrokerSelection? = nil, brokerUS: BrokerSelection? = nil) {
        self.selectedMarket = selectedMarket
        self.simulation = simulation
        self.brokerIndia = brokerIndia
        self.brokerUS = brokerUS
    }

    public func broker(for market: Market) -> BrokerSelection? { market == .india ? brokerIndia : brokerUS }

    public mutating func setBroker(_ selection: BrokerSelection?, for market: Market) {
        if market == .india { brokerIndia = selection } else { brokerUS = selection }
    }
}

/// Everything saved across launches: paper balances, orders, trades, positions, watchlist, simulator prices, settings.
/// Trading mode is intentionally not saved: the app always starts in Paper.
public struct PersistedState: Codable, Hashable, Sendable {
    public static let currentSchemaVersion = 1

    public var schemaVersion: Int
    public var savedAt: Date
    public var paper: PaperAccountState
    public var watchlist: [WatchlistItem]
    public var simulator: SimulatorSnapshot?
    public var settings: AppSettings

    public init(schemaVersion: Int = PersistedState.currentSchemaVersion, savedAt: Date, paper: PaperAccountState,
                watchlist: [WatchlistItem], simulator: SimulatorSnapshot?, settings: AppSettings) {
        self.schemaVersion = schemaVersion
        self.savedAt = savedAt
        self.paper = paper
        self.watchlist = watchlist
        self.simulator = simulator
        self.settings = settings
    }
}

public protocol StateStore: AnyObject {
    func load() throws -> PersistedState?
    func save(_ state: PersistedState) throws
    func reset() throws
}

/// Stores state as a JSON file, written atomically so a crash mid-save cannot corrupt it.
public final class FileStateStore: StateStore {
    public let url: URL

    public init(url: URL) {
        self.url = url
    }

    public static func defaultURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("TradeDesk", isDirectory: true).appendingPathComponent("state.json")
    }

    public func load() throws -> PersistedState? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(PersistedState.self, from: data)
    }

    public func save(_ state: PersistedState) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try encoder.encode(state).write(to: url, options: .atomic)
    }

    public func reset() throws {
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }
}

public final class InMemoryStateStore: StateStore {
    public private(set) var data: Data?
    public init() {}
    public func load() throws -> PersistedState? {
        guard let data else { return nil }
        return try JSONDecoder().decode(PersistedState.self, from: data)
    }
    public func save(_ state: PersistedState) throws { data = try JSONEncoder().encode(state) }
    public func reset() throws { data = nil }
}
