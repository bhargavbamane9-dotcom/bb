import SwiftUI
import TradingCore

struct OrdersView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    @Binding var showSettings: Bool
    @State private var segment: Segment = .open

    enum Segment: String, CaseIterable, Identifiable {
        case open = "Open", history = "History", trades = "Trades"
        var id: String { rawValue }
    }

    private var currency: Currency { model.market.currency }
    private var orders: [Order] { model.paper.orders.filter { $0.currency == currency }.sorted { $0.createdAt > $1.createdAt } }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("Show", selection: $segment) {
                    ForEach(Segment.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .padding()
                .accessibilityIdentifier("ordersSegment")
                if model.mode == .paper {
                    paperList
                } else {
                    liveList
                }
            }
            .navigationTitle("Orders")
            .standardToolbar(showSettings: $showSettings)
            .instrumentDestinations()
        }
    }

    @ViewBuilder private var paperList: some View {
        switch segment {
        case .open:
            let open = orders.filter { $0.status == .pending }
            if open.isEmpty {
                ContentUnavailableView("No open \(currency.rawValue) orders", systemImage: "tray",
                                       description: Text("Limit orders wait here until the price reaches your limit."))
            } else {
                List(open) { order in
                    OrderRow(order: order)
                        .swipeActions { Button("Cancel", role: .destructive) { model.cancel(order) } }
                }
            }
        case .history:
            let done = orders.filter { $0.status != .pending }
            if done.isEmpty {
                ContentUnavailableView("No order history yet", systemImage: "clock")
            } else {
                List(done) { OrderRow(order: $0) }
            }
        case .trades:
            let trades = model.paper.trades.filter { $0.instrument.currency == currency }.sorted { $0.timestamp > $1.timestamp }
            if trades.isEmpty {
                ContentUnavailableView("No trades yet", systemImage: "arrow.left.arrow.right")
            } else {
                List(trades) { TradeRow(trade: $0) }
            }
        }
    }

    @ViewBuilder private var liveList: some View {
        let records = live.orders.filter { $0.request.instrument.market == model.market }
        if !live.isConnected(model.market) {
            LiveNotConnectedView(market: model.market, showSettings: $showSettings)
        } else if records.isEmpty {
            ContentUnavailableView("No live orders this session", systemImage: "tray",
                                   description: Text("Orders you place from this app appear here. Check your broker's app for the full order book."))
        } else {
            List(records) { record in
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(record.request.side.label) \(record.request.instrument.quantityDescription(record.request.quantity)) \(record.request.instrument.displayName)")
                        .font(.headline)
                    Text("\(record.request.type.label)\(record.request.limitPrice.map { " @ \(Format.price($0))" } ?? "") · \(record.status?.state.rawValue ?? "unknown")")
                        .font(.subheadline)
                    if let message = record.status?.message { Text(message).font(.caption).foregroundStyle(.secondary) }
                    Text("Broker order \(record.status?.brokerOrderID ?? "—") · ID \(record.clientOrderID)").font(.caption2).foregroundStyle(.secondary)
                }
                .swipeActions {
                    if !(record.status?.state.isTerminal ?? true) {
                        Button("Cancel", role: .destructive) { Task { await live.cancel(record) } }
                    }
                }
            }
            .refreshable { await live.refreshOrders() }
            .task { await live.refreshOrders() }
        }
    }
}

struct OrderRow: View {
    @Environment(AppModel.self) private var model
    let order: Order

    var body: some View {
        let i = order.instrument
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(order.side.label.uppercased())
                    .font(.caption.weight(.heavy))
                    .foregroundStyle(order.side == .buy ? .green : .red)
                Text(i.displayName).font(.headline).lineLimit(1).minimumScaleFactor(0.7)
                Spacer()
                Text(order.status.label)
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(statusColor.opacity(0.15), in: Capsule())
                    .foregroundStyle(statusColor)
            }
            Text("\(i.quantityDescription(order.quantity)) · \(order.type.label)\(order.limitPrice.map { " @ \(Format.price($0, tick: i.tickSize))" } ?? "")")
                .font(.subheadline)
            if let fill = order.fillPrice, let at = order.filledAt {
                Text("Filled @ \(Format.price(fill, tick: i.tickSize)) · \(Format.timestamp(at, in: i.timeZone))")
                    .font(.caption).foregroundStyle(.secondary)
            } else {
                Text("Placed \(Format.timestamp(order.createdAt, in: i.timeZone))\(order.reservedFunds > 0 ? " · holding \(Format.money(order.reservedFunds, i.currency))" : "")")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if let message = order.statusMessage { Text(message).font(.caption).foregroundStyle(.secondary) }
            if order.status == .pending {
                Button("Cancel order", role: .destructive) { model.cancel(order) }
                    .font(.caption)
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("cancelOrder.\(i.symbol)")
            }
        }
        .accessibilityIdentifier("order.\(i.symbol).\(order.status.rawValue)")
    }

    private var statusColor: Color {
        switch order.status {
        case .pending: return .orange
        case .filled: return .green
        case .cancelled, .expired: return .secondary
        case .rejected: return .red
        }
    }
}

struct TradeRow: View {
    let trade: Trade

    var body: some View {
        let i = trade.instrument
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(trade.side.label.uppercased()).font(.caption.weight(.heavy)).foregroundStyle(trade.side == .buy ? .green : .red)
                Text(i.displayName).font(.headline).lineLimit(1).minimumScaleFactor(0.7)
                Spacer()
                if trade.realizedPnL != 0 { PnLText(value: trade.realizedPnL, currency: i.currency, font: .subheadline) }
            }
            Text("\(i.quantityDescription(trade.quantity)) @ \(Format.price(trade.price, tick: i.tickSize)) · value \(Format.money(trade.value, i.currency))")
                .font(.subheadline)
            Text("\(trade.isExpirySettlement ? "Expiry settlement · " : "")\(Format.timestamp(trade.timestamp, in: i.timeZone))")
                .font(.caption).foregroundStyle(.secondary)
        }
    }
}
