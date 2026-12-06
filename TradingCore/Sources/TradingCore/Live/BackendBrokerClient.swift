import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Talks to the TradeDesk backend (see `backend/`), which holds broker secrets and calls the broker's official API.
/// The phone only stores the backend URL and a per-device app token (in the Keychain).
public final class BackendBrokerClient: LiveBrokerService {
    public let baseURL: URL
    private let token: String
    private let session: URLSession

    public init(baseURL: URL, appToken: String, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.token = appToken
        self.session = session
    }

    struct ErrorEnvelope: Decodable {
        struct Body: Decodable { var code: String?; var message: String? }
        var error: Body
    }
    struct OrderEnvelope: Decodable { var order: LiveOrderStatus }
    struct QuotesEnvelope: Decodable { var quotes: [Quote] }
    struct InstrumentsEnvelope: Decodable { var instruments: [Instrument] }

    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { d in
            let c = try d.singleValueContainer()
            let string = try c.decode(String.self)
            let withFraction = ISO8601DateFormatter()
            withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = withFraction.date(from: string) ?? ISO8601DateFormatter().date(from: string) { return date }
            throw DecodingError.dataCorruptedError(in: c, debugDescription: "Bad date \(string)")
        }
        return decoder
    }()

    static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }()

    private func path(_ market: Market, _ rest: String) -> String { "/v1/markets/\(market.rawValue)/\(rest)" }

    /// Sends a request. 404 is returned to the caller; other non-2xx statuses become `BrokerError`s.
    func send(_ method: String, _ path: String, query: [URLQueryItem] = [], body: Data? = nil) async throws -> (Data, Int) {
        var components = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { components.queryItems = query }
        var request = URLRequest(url: components.url!, timeoutInterval: 15)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw BrokerError.transport(error.localizedDescription)
        }
        guard let http = response as? HTTPURLResponse else { throw BrokerError.transport("No HTTP response") }
        let message = (try? Self.decoder.decode(ErrorEnvelope.self, from: data))?.error.message
            ?? String(data: data, encoding: .utf8) ?? "HTTP \(http.statusCode)"
        switch http.statusCode {
        case 200..<300, 404: return (data, http.statusCode)
        case 401, 403: throw BrokerError.unauthorized(message)
        case 409: throw BrokerError.duplicate(message)
        case 400..<500: throw BrokerError.rejected(message)
        default: throw BrokerError.server(http.statusCode, message)
        }
    }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try Self.decoder.decode(type, from: data) } catch { throw BrokerError.decoding("\(error)") }
    }

    public func capabilities(market: Market) async throws -> BrokerCapabilities {
        let (data, status) = try await send("GET", path(market, "capabilities"))
        if status == 404 { throw BrokerError.notConfigured }
        return try decode(BrokerCapabilities.self, data)
    }

    public func search(_ query: String, market: Market) async throws -> [Instrument] {
        let (data, _) = try await send("GET", path(market, "search"), query: [URLQueryItem(name: "q", value: query)])
        return try decode(InstrumentsEnvelope.self, data).instruments
    }

    public func quotes(for instruments: [Instrument], market: Market) async throws -> [Quote] {
        guard !instruments.isEmpty else { return [] }
        let ids = instruments.map { "\($0.exchange.rawValue):\($0.symbol)" }.joined(separator: ",")
        let (data, _) = try await send("GET", path(market, "quotes"), query: [URLQueryItem(name: "symbols", value: ids)])
        return try decode(QuotesEnvelope.self, data).quotes
    }

    public func placeOrder(_ payload: LiveOrderPayload) async throws -> LiveOrderStatus {
        let body = try Self.encoder.encode(payload)
        let (data, status) = try await send("POST", path(payload.market, "orders"), body: body)
        if status == 404 { throw BrokerError.notConfigured }
        return try decode(OrderEnvelope.self, data).order
    }

    public func orderStatus(clientOrderID: String, market: Market) async throws -> LiveOrderStatus? {
        let (data, status) = try await send("GET", path(market, "orders/by-client-id/\(clientOrderID)"))
        if status == 404 { return nil }
        return try decode(OrderEnvelope.self, data).order
    }

    public func cancelOrder(brokerOrderID: String, market: Market) async throws -> LiveOrderStatus {
        let (data, _) = try await send("DELETE", path(market, "orders/\(brokerOrderID)"))
        return try decode(OrderEnvelope.self, data).order
    }

    public func futures(underlying: String, market: Market) async throws -> [Instrument] {
        let (data, _) = try await send("GET", path(market, "futures"), query: [URLQueryItem(name: "underlying", value: underlying)])
        return try decode(InstrumentsEnvelope.self, data).instruments
    }

    public func optionChain(underlying: String, expiry: Date?, market: Market) async throws -> LiveOptionChain {
        var query = [URLQueryItem(name: "underlying", value: underlying)]
        if let expiry {
            let formatter = ISO8601DateFormatter()
            query.append(URLQueryItem(name: "expiry", value: formatter.string(from: expiry)))
        }
        let (data, _) = try await send("GET", path(market, "options/chain"), query: query)
        return try decode(LiveOptionChain.self, data)
    }

    public func estimate(_ payload: LiveOrderPayload) async throws -> LiveOrderEstimate {
        let (data, _) = try await send("POST", path(payload.market, "orders/estimate"), body: try Self.encoder.encode(payload))
        return try decode(LiveOrderEstimate.self, data)
    }

    public func account(market: Market) async throws -> LiveAccountSnapshot {
        let (data, _) = try await send("GET", path(market, "account"))
        return try decode(LiveAccountSnapshot.self, data)
    }
}
