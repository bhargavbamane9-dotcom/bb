import Foundation
import Observation
import TradingCore

/// Live-trading state per market: which broker, the backend client, what the account supports, live quotes and orders.
@MainActor
@Observable
final class LiveTradingModel {
    enum Connection: Equatable {
        case notConfigured
        case connecting
        case connected(BrokerCapabilities)
        case failed(String)

        var capabilities: BrokerCapabilities? {
            if case .connected(let caps) = self { return caps }
            return nil
        }
    }

    struct LiveOrderRecord: Identifiable, Equatable {
        var id: String { clientOrderID }
        let clientOrderID: String
        let request: OrderRequest
        var status: LiveOrderStatus?
        let submittedAt: Date
    }

    private(set) var connections: [Market: Connection] = [.india: .notConfigured, .us: .notConfigured]
    private(set) var selections: [Market: BrokerSelection] = [:]
    private(set) var quotes: [String: Quote] = [:]
    private(set) var orders: [LiveOrderRecord] = []
    private(set) var accounts: [Market: LiveAccountSnapshot] = [:]
    private(set) var quoteHistory: [String: [PricePoint]] = [:]
    var lastError: String?
    @ObservationIgnored private var clients: [Market: LiveBrokerService] = [:]
    /// One coordinator per order ticket (client order ID), kept for the session so reopening a review can't re-send.
    @ObservationIgnored private var coordinators: [String: OrderSubmissionCoordinator] = [:]

    func connection(_ market: Market) -> Connection { connections[market] ?? .notConfigured }
    func capabilities(_ market: Market) -> BrokerCapabilities? { connection(market).capabilities }
    func isConnected(_ market: Market) -> Bool { capabilities(market) != nil }
    func selection(_ market: Market) -> BrokerSelection? { selections[market] }
    func client(_ market: Market) -> LiveBrokerService? { clients[market] }

    static func tokenAccount(_ market: Market) -> String { "backend-\(market.rawValue)" }

    func restore(settings: AppSettings) {
        for market in Market.allCases {
            guard let selection = settings.broker(for: market) else { continue }
            selections[market] = selection
            if let token = Keychain.token(for: Self.tokenAccount(market)), let url = URL(string: selection.backendURL) {
                clients[market] = BackendBrokerClient(baseURL: url, appToken: token)
            }
        }
    }

    /// Saves the selection, stores the token in the Keychain and asks the backend what this account supports.
    func connect(market: Market, selection: BrokerSelection, token: String?) async {
        guard selection.broker.isImplemented else {
            connections[market] = .failed("\(selection.broker.displayName) isn't supported yet. Paper trading is still available.")
            return
        }
        guard let url = URL(string: selection.backendURL), url.scheme == "https" || url.host == "localhost" || url.host == "127.0.0.1" else {
            connections[market] = .failed("Enter your backend's https:// URL.")
            return
        }
        if let token, !token.isEmpty { Keychain.setToken(token, for: Self.tokenAccount(market)) }
        guard let stored = Keychain.token(for: Self.tokenAccount(market)) else {
            connections[market] = .failed("Enter the app token from your backend's configuration.")
            return
        }
        selections[market] = selection
        let client = BackendBrokerClient(baseURL: url, appToken: stored)
        clients[market] = client
        connections[market] = .connecting
        do {
            let caps = try await client.capabilities(market: market)
            guard caps.broker == selection.broker else {
                connections[market] = .failed("The backend is configured for \(caps.broker.displayName), not \(selection.broker.displayName).")
                return
            }
            connections[market] = .connected(caps)
        } catch {
            connections[market] = .failed(error.localizedDescription)
        }
    }

    func refreshCapabilities(_ market: Market) async {
        guard let client = clients[market] else { return }
        do { connections[market] = .connected(try await client.capabilities(market: market)) }
        catch { connections[market] = .failed(error.localizedDescription) }
    }

    func disconnect(_ market: Market) {
        Keychain.setToken(nil, for: Self.tokenAccount(market))
        clients[market] = nil
        selections[market] = nil
        connections[market] = .notConfigured
        accounts[market] = nil
    }

    // MARK: - Data

    func search(_ query: String, market: Market) async -> [Instrument] {
        guard let client = clients[market], let caps = capabilities(market) else { return [] }
        do {
            return try await client.search(query, market: market).filter { caps.supports($0) || $0.kind == .index }
        } catch {
            lastError = error.localizedDescription
            return []
        }
    }

    /// Polls quotes for the given instruments while the calling view is on screen (cancelled when it disappears).
    func trackQuotes(_ instruments: [Instrument], market: Market) async {
        guard !instruments.isEmpty else { return }
        while !Task.isCancelled {
            if let client = clients[market], isConnected(market) {
                do {
                    for quote in try await client.quotes(for: instruments, market: market) {
                        quotes[quote.instrumentID] = quote
                        var points = quoteHistory[quote.instrumentID] ?? []
                        if points.last?.time != quote.timestamp {
                            points.append(PricePoint(time: quote.timestamp, price: quote.last.doubleValue))
                            quoteHistory[quote.instrumentID] = Array(points.suffix(600))
                        }
                    }
                } catch {
                    lastError = error.localizedDescription
                }
            }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    func refreshAccount(_ market: Market) async {
        guard let client = clients[market] else { return }
        do { accounts[market] = try await client.account(market: market) }
        catch { lastError = error.localizedDescription }
    }

    // MARK: - Orders

    func coordinator(for request: OrderRequest) -> OrderSubmissionCoordinator? {
        if let existing = coordinators[request.clientOrderID] { return existing }
        guard let client = clients[request.instrument.market] else { return nil }
        let coordinator = OrderSubmissionCoordinator(payload: LiveOrderPayload(request: request), service: client)
        coordinators[request.clientOrderID] = coordinator
        return coordinator
    }

    func futures(underlying: Instrument) async -> [Instrument] {
        guard let client = clients[underlying.market] else { return [] }
        do { return try await client.futures(underlying: underlying.symbol, market: underlying.market) }
        catch { lastError = error.localizedDescription; return [] }
    }

    func optionChain(underlying: Instrument, expiry: Date?) async -> LiveOptionChain? {
        guard let client = clients[underlying.market] else { return nil }
        do { return try await client.optionChain(underlying: underlying.symbol, expiry: expiry, market: underlying.market) }
        catch { lastError = error.localizedDescription; return nil }
    }

    func estimate(_ request: OrderRequest) async -> LiveOrderEstimate? {
        guard let client = clients[request.instrument.market] else { return nil }
        return try? await client.estimate(LiveOrderPayload(request: request))
    }

    func record(_ request: OrderRequest, status: LiveOrderStatus) {
        if let index = orders.firstIndex(where: { $0.clientOrderID == request.clientOrderID }) {
            orders[index].status = status
        } else {
            orders.insert(LiveOrderRecord(clientOrderID: request.clientOrderID, request: request, status: status, submittedAt: Date()), at: 0)
        }
    }

    func refreshOrders() async {
        for entry in orders where !(entry.status?.state.isTerminal ?? false) {
            let market = entry.request.instrument.market
            guard let client = clients[market] else { continue }
            if let status = try? await client.orderStatus(clientOrderID: entry.clientOrderID, market: market),
               let index = orders.firstIndex(where: { $0.clientOrderID == entry.clientOrderID }) {
                orders[index].status = status
            }
        }
    }

    func cancel(_ entry: LiveOrderRecord) async {
        let market = entry.request.instrument.market
        guard let client = clients[market], let id = entry.status?.brokerOrderID else { return }
        do {
            let status = try await client.cancelOrder(brokerOrderID: id, market: market)
            record(entry.request, status: status)
        } catch {
            lastError = error.localizedDescription
        }
    }
}
