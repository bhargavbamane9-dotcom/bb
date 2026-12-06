import Foundation

public enum PaperTradingError: Error, Equatable, LocalizedError {
    case duplicateClientOrderID(existingOrderID: UUID)
    case invalidQuantity
    case invalidLimitPrice(String)
    case notTradable
    case contractExpired
    case insufficientFunds(required: Decimal, available: Decimal, currency: Currency)
    case insufficientHoldings(available: Int)
    case orderNotFound
    case orderNotOpen
    case noQuote

    public var errorDescription: String? {
        switch self {
        case .duplicateClientOrderID:
            return "This order was already placed. It was not sent again."
        case .invalidQuantity:
            return "Quantity must be at least 1."
        case .invalidLimitPrice(let reason):
            return reason
        case .notTradable:
            return "This instrument can't be traded directly (indices are quoted only — trade their futures or options)."
        case .contractExpired:
            return "This contract has expired."
        case let .insufficientFunds(required, available, currency):
            return "Insufficient funds: needs \(Format.money(required, currency)), available \(Format.money(available, currency))."
        case .insufficientHoldings(let available):
            return "You can sell at most \(available) shares (short selling stocks is not supported in paper trading)."
        case .orderNotFound:
            return "Order not found."
        case .orderNotOpen:
            return "Only open orders can be cancelled."
        case .noQuote:
            return "No price available for this instrument."
        }
    }
}

/// Paper accounts: separate INR and USD balances plus orders, executions and positions. Persisted as JSON.
public struct PaperAccountState: Codable, Hashable, Sendable {
    public var inr: CashAccount
    public var usd: CashAccount
    public var orders: [Order]
    public var trades: [Trade]
    public var positions: [Position]

    public static let defaultINR: Decimal = 1_000_000
    public static let defaultUSD: Decimal = 100_000

    public static func fresh(inr: Decimal = defaultINR, usd: Decimal = defaultUSD) -> PaperAccountState {
        PaperAccountState(inr: CashAccount(currency: .inr, startingBalance: inr),
                          usd: CashAccount(currency: .usd, startingBalance: usd), orders: [], trades: [], positions: [])
    }

    public subscript(currency: Currency) -> CashAccount {
        get { currency == .inr ? inr : usd }
        set { if currency == .inr { inr = newValue } else { usd = newValue } }
    }
}

public final class PaperTradingEngine {
    public private(set) var state: PaperAccountState
    /// When false, orders only fill while the instrument's exchange session is open.
    public var practiceOutsideMarketHours: Bool

    public init(state: PaperAccountState = .fresh(), practiceOutsideMarketHours: Bool = true) {
        self.state = state
        self.practiceOutsideMarketHours = practiceOutsideMarketHours
    }

    // MARK: - Queries

    public var openOrders: [Order] { state.orders.filter { $0.status == .pending } }

    public func position(for instrumentID: String) -> Position? {
        state.positions.first { $0.instrument.id == instrumentID }
    }

    public func order(clientOrderID: String) -> Order? {
        state.orders.first { $0.clientOrderID == clientOrderID }
    }

    public func reserved(_ currency: Currency) -> Decimal {
        openOrders.filter { $0.currency == currency }.reduce(0) { $0 + $1.reservedFunds }
    }

    /// Margin currently blocked by open futures and short option positions.
    public func blockedMargin(_ currency: Currency, prices: PriceLookup) -> Decimal {
        state.positions.filter { $0.instrument.currency == currency }.reduce(Decimal(0)) { total, p in
            total + margin(for: p, prices: prices)
        }
    }

    public func margin(for position: Position, prices: PriceLookup) -> Decimal {
        let i = position.instrument
        let mark = prices.quote(for: i)?.last ?? position.averagePrice
        switch i.kind {
        case .future:
            return MarginCalculator.futuresMargin(i, price: mark, contracts: abs(position.quantity))
        case .option where position.quantity < 0:
            let underlying = prices.underlyingPrice(for: i) ?? i.strike ?? 0
            return MarginCalculator.shortOptionMargin(i, optionPrice: mark, underlyingPrice: underlying, contracts: -position.quantity)
        default:
            return 0
        }
    }

    public func available(_ currency: Currency, prices: PriceLookup) -> Decimal {
        state[currency].cash - blockedMargin(currency, prices: prices) - reserved(currency)
    }

    public func summary(_ currency: Currency, prices: PriceLookup) -> AccountSummary {
        var unrealized: Decimal = 0
        var futuresUnrealized: Decimal = 0
        var value: Decimal = 0
        for p in state.positions where p.instrument.currency == currency {
            let mark = prices.quote(for: p.instrument)?.last ?? p.averagePrice
            let pnl = p.unrealizedPnL(mark: mark)
            unrealized += pnl
            if p.instrument.kind == .future { futuresUnrealized += pnl } else { value += p.marketValue(mark: mark) }
        }
        let account = state[currency]
        return AccountSummary(currency: currency, startingBalance: account.startingBalance, cash: account.cash,
                              blockedMargin: blockedMargin(currency, prices: prices), reservedForOrders: reserved(currency),
                              unrealizedPnL: unrealized, realizedPnL: account.realizedPnL, positionsValue: value,
                              futuresUnrealized: futuresUnrealized)
    }

    // MARK: - Pre-trade

    /// Splits an order into the part that closes an existing position and the part that opens new exposure.
    public func split(_ request: OrderRequest) -> (closing: Int, opening: Int) {
        let held = position(for: request.instrument.id)?.quantity ?? 0
        let delta = request.side.sign * request.quantity
        let closing = (held != 0 && (held > 0) != (delta > 0)) ? min(abs(held), request.quantity) : 0
        return (closing, request.quantity - closing)
    }

    /// Quantity of a stock that can still be sold (held minus shares already committed to open sell orders).
    public func sellableQuantity(_ instrumentID: String) -> Int {
        let held = max(0, position(for: instrumentID)?.quantity ?? 0)
        let pending = openOrders.filter { $0.instrument.id == instrumentID && $0.side == .sell }.reduce(0) { $0 + $1.quantity }
        return max(0, held - pending)
    }

    public func preview(_ request: OrderRequest, quote: Quote, prices: PriceLookup, now: Date) -> OrderPreview {
        let i = request.instrument
        let qty = max(request.quantity, 0)
        let price = FillRules.estimatedPrice(side: request.side, type: request.type, limitPrice: request.limitPrice, quote: quote)
        let value = (price * Decimal(qty) * i.unitsPerContract).rounded(scale: 2)
        let (closing, opening) = split(request)
        var warnings: [String] = []
        var blocking: String?
        var premium: Decimal?
        var margin: Decimal?
        var requirement = OrderPreview.Requirement.none
        var required: Decimal = 0

        switch i.kind {
        case .stock, .etf:
            requirement = .cash
            if request.side == .buy { required = value }
        case .future:
            requirement = .margin
            margin = MarginCalculator.futuresMargin(i, price: price, contracts: opening)
            required = margin ?? 0
            if closing > 0 { warnings.append("\(closing) \(i.quantityUnit(closing)) will close part of your existing position.") }
        case .option:
            premium = value
            if request.side == .buy {
                requirement = .premiumPayable
                required = value
            } else {
                requirement = opening > 0 ? .margin : .premiumReceivable
                if opening > 0 {
                    let underlying = prices.underlyingPrice(for: i) ?? i.strike ?? 0
                    margin = MarginCalculator.shortOptionMargin(i, optionPrice: price, underlyingPrice: underlying, contracts: opening)
                    required = margin ?? 0
                    warnings.append("Selling options you don't own (writing) has large or unlimited risk.")
                }
            }
        case .index:
            break
        }

        let available = self.available(i.currency, prices: prices)
        if let reason = validationError(request, quote: quote, now: now) {
            blocking = reason.errorDescription
        } else if required > available {
            blocking = PaperTradingError.insufficientFunds(required: required, available: available, currency: i.currency).errorDescription
        }

        let status = i.schedule.status(at: now)
        if !status.isOpen {
            warnings.append(practiceOutsideMarketHours
                ? "\(i.exchange.displayName) is closed. Practice mode keeps simulated prices moving, so this paper order can still fill."
                : "\(i.exchange.displayName) is closed. The order will wait until the market opens.")
        }
        if request.type == .limit, let limit = request.limitPrice, quote.last > 0 {
            let distance = abs(((limit - quote.last) / quote.last).doubleValue)
            if distance > 0.05 { warnings.append(String(format: "Limit is %.1f%% away from the last price.", distance * 100)) }
        }
        if let expiry = i.expiry, expiry.timeIntervalSince(now) < 2 * 24 * 3600 {
            warnings.append("This contract expires soon (\(Format.weekdayDay(expiry, in: i.timeZone))).")
        }

        return OrderPreview(request: request, estimatedPrice: price, units: qty * i.lotSize, estimatedValue: value,
                            premium: premium, margin: margin, requirement: requirement, requiredFunds: required,
                            availableFunds: available, closingQuantity: closing, openingQuantity: opening,
                            warnings: warnings, blockingReason: blocking)
    }

    private func validationError(_ request: OrderRequest, quote: Quote, now: Date) -> PaperTradingError? {
        let i = request.instrument
        if let existing = order(clientOrderID: request.clientOrderID) { return .duplicateClientOrderID(existingOrderID: existing.id) }
        if !i.isTradable { return .notTradable }
        if request.quantity < 1 { return .invalidQuantity }
        if i.isExpired(at: now) { return .contractExpired }
        if request.type == .limit {
            guard let limit = request.limitPrice, limit > 0 else { return .invalidLimitPrice("Enter a limit price above zero.") }
            let tick = i.tick(at: limit)
            if !limit.isMultiple(ofTick: tick) {
                return .invalidLimitPrice("Limit price must be a multiple of the tick size \(Format.price(tick, tick: tick)).")
            }
        }
        if (i.kind == .stock || i.kind == .etf) && request.side == .sell {
            let sellable = sellableQuantity(i.id)
            if request.quantity > sellable { return .insufficientHoldings(available: sellable) }
        }
        if quote.bid <= 0 && quote.ask <= 0 { return .noQuote }
        return nil
    }

    // MARK: - Orders

    /// Places a paper order. The same `clientOrderID` can only ever create one order.
    @discardableResult
    public func submit(_ request: OrderRequest, quote: Quote, prices: PriceLookup, now: Date) throws -> Order {
        if let error = validationError(request, quote: quote, now: now) { throw error }
        let preview = preview(request, quote: quote, prices: prices, now: now)
        if preview.requiredFunds > preview.availableFunds {
            throw PaperTradingError.insufficientFunds(required: preview.requiredFunds, available: preview.availableFunds,
                                                      currency: request.instrument.currency)
        }
        let order = Order(id: UUID(), clientOrderID: request.clientOrderID, instrument: request.instrument, side: request.side,
                          type: request.type, quantity: request.quantity, limitPrice: request.type == .limit ? request.limitPrice : nil,
                          status: .pending, createdAt: now, updatedAt: now, fillPrice: nil, filledAt: nil,
                          reservedFunds: preview.requiredFunds, statusMessage: nil)
        state.orders.append(order)
        let index = state.orders.count - 1
        if canTrade(order.instrument, now: now) {
            tryFill(index: index, quote: quote, prices: prices, now: now)
        } else {
            state.orders[index].statusMessage = "Waiting for \(order.instrument.exchange.displayName) to open"
        }
        return state.orders[index]
    }

    @discardableResult
    public func cancel(orderID: UUID, now: Date) throws -> Order {
        guard let index = state.orders.firstIndex(where: { $0.id == orderID }) else { throw PaperTradingError.orderNotFound }
        guard state.orders[index].status == .pending else { throw PaperTradingError.orderNotOpen }
        state.orders[index].status = .cancelled
        state.orders[index].reservedFunds = 0
        state.orders[index].updatedAt = now
        state.orders[index].statusMessage = "Cancelled by you"
        return state.orders[index]
    }

    /// Checks every open order against fresh quotes. Returns the executions that happened.
    @discardableResult
    public func process(prices: PriceLookup, now: Date) -> [Trade] {
        var trades: [Trade] = []
        for index in state.orders.indices where state.orders[index].status == .pending {
            let order = state.orders[index]
            if order.instrument.isExpired(at: now) {
                state.orders[index].status = .expired
                state.orders[index].reservedFunds = 0
                state.orders[index].updatedAt = now
                state.orders[index].statusMessage = "Contract expired before the order filled"
                continue
            }
            guard canTrade(order.instrument, now: now), let quote = prices.quote(for: order.instrument) else { continue }
            if let trade = tryFill(index: index, quote: quote, prices: prices, now: now) { trades.append(trade) }
        }
        return trades
    }

    private func canTrade(_ instrument: Instrument, now: Date) -> Bool {
        practiceOutsideMarketHours || instrument.schedule.status(at: now).isOpen
    }

    @discardableResult
    private func tryFill(index: Int, quote: Quote, prices: PriceLookup, now: Date) -> Trade? {
        let order = state.orders[index]
        guard order.status == .pending, let price = FillRules.executionPrice(for: order, quote: quote) else { return nil }

        // Re-check funds at the actual execution price, after releasing this order's own reservation.
        state.orders[index].reservedFunds = 0
        let request = OrderRequest(clientOrderID: order.clientOrderID, instrument: order.instrument, side: order.side,
                                   type: order.type, quantity: order.quantity, limitPrice: order.limitPrice)
        let needed = requiredFunds(request, price: price, prices: prices)
        let available = self.available(order.currency, prices: prices)
        if needed > available {
            state.orders[index].status = .rejected
            state.orders[index].updatedAt = now
            state.orders[index].statusMessage = PaperTradingError.insufficientFunds(required: needed, available: available,
                                                                                     currency: order.currency).errorDescription
            return nil
        }

        let trade = applyExecution(instrument: order.instrument, side: order.side, quantity: order.quantity, price: price,
                                   orderID: order.id, now: now, isSettlement: false)
        state.orders[index].status = .filled
        state.orders[index].fillPrice = price
        state.orders[index].filledAt = now
        state.orders[index].updatedAt = now
        state.orders[index].statusMessage = nil
        return trade
    }

    private func requiredFunds(_ request: OrderRequest, price: Decimal, prices: PriceLookup) -> Decimal {
        let i = request.instrument
        let (_, opening) = split(request)
        let value = price * Decimal(request.quantity) * i.unitsPerContract
        switch i.kind {
        case .stock, .etf: return request.side == .buy ? value : 0
        case .future: return MarginCalculator.futuresMargin(i, price: price, contracts: opening)
        case .option:
            if request.side == .buy { return value }
            guard opening > 0 else { return 0 }
            let underlying = prices.underlyingPrice(for: i) ?? i.strike ?? 0
            // Premium received on the sale offsets part of the margin.
            let credit = price * Decimal(opening) * i.unitsPerContract
            return max(0, MarginCalculator.shortOptionMargin(i, optionPrice: price, underlyingPrice: underlying, contracts: opening) - credit)
        case .index: return 0
        }
    }

    /// Updates position, cash and realised P&L for one execution.
    ///
    /// Stocks and options settle the full premium/price in cash. Futures only move cash by realised P&L (margin is
    /// blocked, not spent). P&L always uses price × quantity × lot size × multiplier.
    @discardableResult
    func applyExecution(instrument i: Instrument, side: OrderSide, quantity: Int, price: Decimal, orderID: UUID?,
                        now: Date, isSettlement: Bool) -> Trade {
        let units = i.unitsPerContract
        let existingIndex = state.positions.firstIndex { $0.instrument.id == i.id }
        var position = existingIndex.map { state.positions[$0] }
            ?? Position(instrument: i, quantity: 0, averagePrice: 0, realizedPnL: 0, openedAt: now, updatedAt: now)
        let held = position.quantity
        let delta = side.sign * quantity
        let closing = (held != 0 && (held > 0) != (delta > 0)) ? min(abs(held), quantity) : 0
        let opening = quantity - closing
        let direction: Decimal = held > 0 ? 1 : -1
        let realized = closing > 0 ? (Decimal(closing) * (price - position.averagePrice) * direction * units).rounded(scale: 2) : 0

        let newQuantity = held + delta
        if closing == 0 {
            let totalCost = Decimal(abs(held)) * position.averagePrice + Decimal(quantity) * price
            position.averagePrice = (totalCost / Decimal(abs(held) + quantity)).rounded(scale: 6)
            if held == 0 { position.openedAt = now }
        } else if opening > 0 {
            position.averagePrice = price
            position.openedAt = now
        }
        position.quantity = newQuantity
        position.realizedPnL += realized
        position.updatedAt = now

        if let existingIndex {
            if newQuantity == 0 { state.positions.remove(at: existingIndex) } else { state.positions[existingIndex] = position }
        } else if newQuantity != 0 {
            state.positions.append(position)
        }

        var account = state[i.currency]
        account.realizedPnL += realized
        if i.kind == .future {
            account.cash += realized
        } else {
            account.cash -= Decimal(side.sign) * Decimal(quantity) * price * units
        }
        state[i.currency] = account

        let trade = Trade(id: UUID(), orderID: orderID, instrument: i, side: side, quantity: quantity, price: price,
                          timestamp: now, realizedPnL: realized, isExpirySettlement: isSettlement)
        state.trades.append(trade)
        return trade
    }

    // MARK: - Expiry

    /// Closes positions in expired contracts. Options settle at intrinsic value against the underlying; futures at the
    /// underlying price. (Paper trading cash-settles everything, including physically-settled contracts.)
    @discardableResult
    public func settleExpired(prices: PriceLookup, now: Date) -> [Trade] {
        var trades: [Trade] = []
        for order in state.orders where order.status == .pending && order.instrument.isExpired(at: now) {
            if let index = state.orders.firstIndex(where: { $0.id == order.id }) {
                state.orders[index].status = .expired
                state.orders[index].reservedFunds = 0
                state.orders[index].updatedAt = now
                state.orders[index].statusMessage = "Contract expired before the order filled"
            }
        }
        for position in state.positions where position.instrument.isExpired(at: now) {
            let i = position.instrument
            guard let underlying = prices.underlyingPrice(for: i) else { continue }
            let settlement: Decimal
            switch i.kind {
            case .option:
                settlement = BlackScholes.intrinsic(i.right ?? .call, spot: underlying, strike: i.strike ?? 0).roundedToTick(i.tick(at: underlying))
            case .future:
                settlement = underlying.roundedToTick(i.tickSize)
            default:
                continue
            }
            let side: OrderSide = position.quantity > 0 ? .sell : .buy
            trades.append(applyExecution(instrument: i, side: side, quantity: abs(position.quantity), price: settlement,
                                         orderID: nil, now: now, isSettlement: true))
        }
        return trades
    }

    public func reset(inr: Decimal = PaperAccountState.defaultINR, usd: Decimal = PaperAccountState.defaultUSD) {
        state = .fresh(inr: inr, usd: usd)
    }
}
