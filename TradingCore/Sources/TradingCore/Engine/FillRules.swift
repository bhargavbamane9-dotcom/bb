import Foundation

/// When and at what price a paper order executes.
///
/// - Market buy fills at the ask; market sell fills at the bid.
/// - Buy limit fills only when ask ≤ limit, at the ask — never above the limit.
/// - Sell limit fills only when bid ≥ limit, at the bid — never below the limit.
public enum FillRules {
    public static func executionPrice(side: OrderSide, type: OrderType, limitPrice: Decimal?,
                                      bid: Decimal, ask: Decimal) -> Decimal? {
        switch (type, side) {
        case (.market, .buy):
            return ask > 0 ? ask : nil
        case (.market, .sell):
            return bid > 0 ? bid : nil
        case (.limit, .buy):
            guard let limit = limitPrice, ask > 0, ask <= limit else { return nil }
            let price = ask
            return price <= limit ? price : nil
        case (.limit, .sell):
            guard let limit = limitPrice, bid > 0, bid >= limit else { return nil }
            let price = bid
            return price >= limit ? price : nil
        }
    }

    public static func executionPrice(for order: Order, quote: Quote) -> Decimal? {
        executionPrice(side: order.side, type: order.type, limitPrice: order.limitPrice, bid: quote.bid, ask: quote.ask)
    }

    /// Price used to estimate cost before the order fills.
    public static func estimatedPrice(side: OrderSide, type: OrderType, limitPrice: Decimal?, quote: Quote) -> Decimal {
        if type == .limit, let limit = limitPrice {
            // A marketable limit fills at the better market price; otherwise assume the limit.
            if let fill = executionPrice(side: side, type: .limit, limitPrice: limit, bid: quote.bid, ask: quote.ask) { return fill }
            return limit
        }
        return side == .buy ? quote.ask : quote.bid
    }
}
