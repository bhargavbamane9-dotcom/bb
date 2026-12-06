import Foundation

/// Everything shown on the review screen before an order is confirmed.
public struct OrderPreview: Hashable, Sendable {
    public enum Requirement: String, Hashable, Sendable {
        case cash = "Cash required"
        case premiumPayable = "Premium payable"
        case premiumReceivable = "Premium receivable"
        case margin = "Margin required (est.)"
        case none = "Funds required"
    }

    public var request: OrderRequest
    public var estimatedPrice: Decimal
    /// quantity × lot size
    public var units: Int
    /// Value of the order at the estimated price: price × quantity × lot size × multiplier.
    public var estimatedValue: Decimal
    public var premium: Decimal?
    public var margin: Decimal?
    public var requirement: Requirement
    /// Funds that will be held back if the order is accepted.
    public var requiredFunds: Decimal
    public var availableFunds: Decimal
    public var closingQuantity: Int
    public var openingQuantity: Int
    public var warnings: [String]
    public var blockingReason: String?

    public var canSubmit: Bool { blockingReason == nil }
    public var instrument: Instrument { request.instrument }
    public var currency: Currency { request.instrument.currency }
}

public struct AccountSummary: Hashable, Sendable {
    public var currency: Currency
    public var startingBalance: Decimal
    public var cash: Decimal
    public var blockedMargin: Decimal
    public var reservedForOrders: Decimal
    public var unrealizedPnL: Decimal
    public var realizedPnL: Decimal
    /// Marked value of stock and option positions (premium-settled), signed.
    public var positionsValue: Decimal

    public var available: Decimal { cash - blockedMargin - reservedForOrders }
    /// Net liquidation value: cash + stock/option market value + futures open P&L.
    public var equity: Decimal { cash + positionsValue + futuresUnrealized }
    public var futuresUnrealized: Decimal
    public var totalPnL: Decimal { equity - startingBalance }
}
