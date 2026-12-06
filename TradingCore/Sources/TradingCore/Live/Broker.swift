import Foundation

/// Brokers the "Connect broker" flow offers. Only brokers with an implemented backend adapter can be connected;
/// the others are listed so you can see what is planned and where their official API docs are.
public enum BrokerID: String, Codable, CaseIterable, Identifiable, Hashable, Sendable {
    case zerodha, upstox, angelOne, dhan, fyers, icicidirect
    case alpaca, interactiveBrokers, schwab, tastytrade, tradier

    public var id: String { rawValue }

    public var market: Market {
        switch self {
        case .zerodha, .upstox, .angelOne, .dhan, .fyers, .icicidirect: return .india
        default: return .us
        }
    }

    public var displayName: String {
        switch self {
        case .zerodha: return "Zerodha (Kite Connect)"
        case .upstox: return "Upstox"
        case .angelOne: return "Angel One (SmartAPI)"
        case .dhan: return "Dhan (DhanHQ)"
        case .fyers: return "Fyers"
        case .icicidirect: return "ICICI Direct (Breeze)"
        case .alpaca: return "Alpaca"
        case .interactiveBrokers: return "Interactive Brokers"
        case .schwab: return "Charles Schwab"
        case .tastytrade: return "tastytrade"
        case .tradier: return "Tradier"
        }
    }

    public var docsURL: URL {
        let s: String
        switch self {
        case .zerodha: s = "https://kite.trade/docs/connect/v3/"
        case .upstox: s = "https://upstox.com/developer/api-documentation/"
        case .angelOne: s = "https://smartapi.angelbroking.com/docs"
        case .dhan: s = "https://dhanhq.co/docs/v2/"
        case .fyers: s = "https://myapi.fyers.in/docsv3"
        case .icicidirect: s = "https://api.icicidirect.com/breezeapi/documents/index.html"
        case .alpaca: s = "https://docs.alpaca.markets/"
        case .interactiveBrokers: s = "https://www.interactivebrokers.com/campus/ibkr-api-page/cpapi-v1/"
        case .schwab: s = "https://developer.schwab.com/"
        case .tastytrade: s = "https://developer.tastytrade.com/"
        case .tradier: s = "https://documentation.tradier.com/"
        }
        return URL(string: s)!
    }

    /// True when the backend in this repository implements this broker from its official documentation.
    public var isImplemented: Bool { self == .zerodha || self == .alpaca }

    /// What the broker's API can do at most; the connected account may allow less (see `BrokerCapabilities`).
    public var apiScope: String {
        switch self {
        case .zerodha: return "NSE, BSE, NFO, BFO, MCX, CDS · stocks, futures, options · MARKET/LIMIT/SL/SL-M"
        case .alpaca: return "US stocks & ETFs, US equity options (no futures) · market/limit/stop/stop-limit"
        case .interactiveBrokers: return "Global stocks, futures, options"
        default: return "Stocks, futures and options (adapter not built yet)"
        }
    }

    public static func brokers(for market: Market) -> [BrokerID] { allCases.filter { $0.market == market } }
}

/// What the connected account can actually do, as reported by the backend from the broker's own account APIs
/// (Kite: GET /user/profile → exchanges, products, order_types; Alpaca: GET /v2/account → options_trading_level, …).
public struct BrokerCapabilities: Codable, Hashable, Sendable {
    public var broker: BrokerID
    public var market: Market
    /// "live" or "paper" (Alpaca's paper environment is real broker infrastructure with fake money).
    public var environment: String
    public var accountLabel: String?
    public var exchanges: [Exchange]
    public var instrumentKinds: [InstrumentKind]
    public var orderTypes: [OrderType]
    /// Market data per instrument kind (rawValue → source). Missing = no data entitlement.
    public var marketData: [String: PriceSource]
    public var marketDataDetail: [String: String]
    public var sessionExpiresAt: Date?
    public var notes: [String]

    public init(broker: BrokerID, market: Market, environment: String, accountLabel: String?, exchanges: [Exchange],
                instrumentKinds: [InstrumentKind], orderTypes: [OrderType], marketData: [String: PriceSource],
                marketDataDetail: [String: String], sessionExpiresAt: Date?, notes: [String]) {
        self.broker = broker
        self.market = market
        self.environment = environment
        self.accountLabel = accountLabel
        self.exchanges = exchanges
        self.instrumentKinds = instrumentKinds
        self.orderTypes = orderTypes
        self.marketData = marketData
        self.marketDataDetail = marketDataDetail
        self.sessionExpiresAt = sessionExpiresAt
        self.notes = notes
    }

    public func supports(_ instrument: Instrument) -> Bool {
        exchanges.contains(instrument.exchange) && instrumentKinds.contains(instrument.kind)
    }

    public func supports(_ type: OrderType) -> Bool { orderTypes.contains(type) }

    public func dataSource(for kind: InstrumentKind) -> PriceSource? { marketData[kind.rawValue] }
}

public enum LiveOrderState: String, Codable, Hashable, Sendable {
    case accepted, open, partiallyFilled, filled, cancelled, rejected, expired, unknown

    public var isTerminal: Bool { [.filled, .cancelled, .rejected, .expired].contains(self) }
}

public struct LiveOrderStatus: Codable, Hashable, Sendable {
    public var brokerOrderID: String
    public var clientOrderID: String
    public var state: LiveOrderState
    public var filledQuantity: Int
    public var averagePrice: Decimal?
    public var message: String?
    public var updatedAt: Date?

    public init(brokerOrderID: String, clientOrderID: String, state: LiveOrderState, filledQuantity: Int = 0,
                averagePrice: Decimal? = nil, message: String? = nil, updatedAt: Date? = nil) {
        self.brokerOrderID = brokerOrderID
        self.clientOrderID = clientOrderID
        self.state = state
        self.filledQuantity = filledQuantity
        self.averagePrice = averagePrice
        self.message = message
        self.updatedAt = updatedAt
    }
}

/// Order sent to the backend. `quantity` is in shares/lots/contracts as shown in the app; `units` is quantity × lot size
/// (what Indian brokers expect in their `quantity` field).
public struct LiveOrderPayload: Codable, Hashable, Sendable {
    public var clientOrderID: String
    public var market: Market
    public var symbol: String
    public var exchange: Exchange
    public var kind: InstrumentKind
    public var side: OrderSide
    public var type: OrderType
    public var quantity: Int
    public var units: Int
    public var limitPrice: Decimal?

    public init(request: OrderRequest) {
        self.clientOrderID = request.clientOrderID
        self.market = request.instrument.market
        self.symbol = request.instrument.symbol
        self.exchange = request.instrument.exchange
        self.kind = request.instrument.kind
        self.side = request.side
        self.type = request.type
        self.quantity = request.quantity
        self.units = request.quantity * request.instrument.lotSize
        self.limitPrice = request.type == .limit ? request.limitPrice : nil
    }
}

public struct LivePosition: Codable, Hashable, Sendable, Identifiable {
    public var symbol: String
    public var exchange: String
    public var quantity: Decimal
    public var averagePrice: Decimal
    public var lastPrice: Decimal?
    public var unrealizedPnL: Decimal?
    public var id: String { "\(exchange):\(symbol)" }
}

public struct LiveAccountSnapshot: Codable, Hashable, Sendable {
    public var currency: Currency
    public var cash: Decimal?
    public var buyingPower: Decimal?
    public var equity: Decimal?
    public var positions: [LivePosition]
    public var asOf: Date
}

/// Option chain as listed by the broker (real expiries and strikes from its instrument master).
public struct LiveOptionChain: Codable, Hashable, Sendable {
    public var underlying: String
    public var expiries: [Date]
    public var expiry: Date?
    public var rows: [OptionChainRow]
}

/// Pre-trade estimate from the broker where it offers one (Kite: POST /margins/orders); otherwise computed by the backend.
public struct LiveOrderEstimate: Codable, Hashable, Sendable {
    public var value: Decimal?
    public var premium: Decimal?
    public var margin: Decimal?
    public var charges: Decimal?
    public var availableFunds: Decimal?
    /// "broker" when the number came from the broker's margin API, "estimate" otherwise.
    public var source: String
    public var notes: [String]?
}

public enum BrokerError: Error, Equatable, LocalizedError {
    /// No response (timeout, connection lost). The order may or may not have reached the broker.
    case transport(String)
    /// The backend answered 5xx: it may have forwarded the order before failing.
    case server(Int, String)
    /// The broker definitively refused the order (validation, funds, permissions). Nothing was placed.
    case rejected(String)
    /// The backend already holds an order with this client order ID.
    case duplicate(String)
    case unauthorized(String)
    case notConfigured
    case decoding(String)

    /// True when the order's fate is unknown and the broker must be asked before any retry.
    public var outcomeIsUnknown: Bool {
        switch self {
        case .transport, .server, .decoding, .duplicate: return true
        default: return false
        }
    }

    public var errorDescription: String? {
        switch self {
        case .transport(let m): return "Connection problem: \(m)"
        case .server(let code, let m): return "Server error \(code): \(m)"
        case .rejected(let m): return "Rejected by broker: \(m)"
        case .duplicate(let m): return "Already submitted: \(m)"
        case .unauthorized(let m): return "Not authorised: \(m)"
        case .notConfigured: return "Connect a broker first."
        case .decoding(let m): return "Unexpected response: \(m)"
        }
    }
}

/// Everything the app needs from a live broker. Implemented by `BackendBrokerClient`, which talks to the backend in
/// `backend/` — broker API keys and access tokens never live on the phone.
public protocol LiveBrokerService: AnyObject {
    func capabilities(market: Market) async throws -> BrokerCapabilities
    func search(_ query: String, market: Market) async throws -> [Instrument]
    func quotes(for instruments: [Instrument], market: Market) async throws -> [Quote]
    func placeOrder(_ payload: LiveOrderPayload) async throws -> LiveOrderStatus
    /// nil means the broker has no order with this client order ID.
    func orderStatus(clientOrderID: String, market: Market) async throws -> LiveOrderStatus?
    func cancelOrder(brokerOrderID: String, market: Market) async throws -> LiveOrderStatus
    func account(market: Market) async throws -> LiveAccountSnapshot
    func futures(underlying: String, market: Market) async throws -> [Instrument]
    func optionChain(underlying: String, expiry: Date?, market: Market) async throws -> LiveOptionChain
    func estimate(_ payload: LiveOrderPayload) async throws -> LiveOrderEstimate
}
