import SwiftUI
import TradingCore

struct TicketContext: Identifiable {
    let id = UUID()
    let instrument: Instrument
    let side: OrderSide
}

struct InstrumentDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    let instrument: Instrument
    @State private var ticket: TicketContext?

    private var quote: Quote? { model.quote(for: instrument) }
    private var canTradeHere: Bool {
        guard instrument.isTradable else { return false }
        if model.mode == .live { return live.capabilities(instrument.market)?.supports(instrument) ?? false }
        return true
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                header
                PriceChartView(points: model.mode == .paper ? model.history(for: instrument) : (live.quoteHistory[instrument.id] ?? []),
                               instrument: instrument, source: quote?.source)
                tradeNotice
                derivativesLinks
                if model.mode == .paper {
                    positionCard
                    openOrders
                    practiceControls
                }
                contractDetails
            }
            .padding()
        }
        .navigationTitle(instrument.displayName)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { model.toggleWatch(instrument) } label: {
                    Image(systemName: model.isWatched(instrument) ? "star.fill" : "star")
                }
                .accessibilityIdentifier("watchToggle")
                .accessibilityLabel(model.isWatched(instrument) ? "Remove from watchlist" : "Add to watchlist")
            }
        }
        // Buy/Sell stay pinned above the tab bar so they're always visible and never hidden under it on small phones.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if canTradeHere { tradeBar }
        }
        .sheet(item: $ticket) { OrderTicketView(instrument: $0.instrument, initialSide: $0.side) }
        .task(id: model.mode) {
            guard model.mode == .live else { return }
            await live.trackQuotes([instrument], market: instrument.market)
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(instrument.isDerivative ? instrument.contractDescription : "\(instrument.name) · \(instrument.kind.label)")
                .font(.subheadline).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let quote {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(Format.money(quote.last, instrument.currency))
                        .font(.system(size: 34, weight: .bold).monospacedDigit())
                        .accessibilityIdentifier("lastPrice")
                    ChangeText(quote: quote, tick: instrument.tickSize)
                }
                if instrument.kind != .index {
                    HStack(spacing: 16) {
                        Text("Bid \(Format.price(quote.bid, tick: instrument.tickSize))")
                        Text("Ask \(Format.price(quote.ask, tick: instrument.tickSize))")
                    }
                    .font(.subheadline.monospacedDigit())
                }
            } else {
                Text(model.mode == .live ? "Waiting for broker price…" : "No price").font(.title2)
            }
            QuoteMetaView(instrument: instrument, quote: quote, status: model.marketStatus(for: instrument))
        }
    }

    private var tradeBar: some View {
        HStack(spacing: 12) {
            Button { ticket = TicketContext(instrument: instrument, side: .buy) } label: {
                Text("Buy").frame(maxWidth: .infinity).font(.headline)
            }
            .buttonStyle(.borderedProminent).tint(.green)
            .accessibilityIdentifier("buyButton")
            Button { ticket = TicketContext(instrument: instrument, side: .sell) } label: {
                Text("Sell").frame(maxWidth: .infinity).font(.headline)
            }
            .buttonStyle(.borderedProminent).tint(.red)
            .accessibilityIdentifier("sellButton")
        }
        .controlSize(.large)
        .padding(.horizontal)
        .padding(.vertical, 10)
        .background(.bar)
    }

    /// Why there is no Buy/Sell bar, when there isn't one.
    @ViewBuilder private var tradeNotice: some View {
        if canTradeHere {
            EmptyView()
        } else if instrument.kind == .index {
            Label("Indices can't be bought directly. Trade their futures or options below.", systemImage: "info.circle")
                .font(.footnote).foregroundStyle(.secondary)
        } else if model.mode == .live {
            Label("Your connected account doesn't support \(instrument.kind.label.lowercased())s on \(instrument.exchange.displayName).",
                  systemImage: "nosign")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }

    /// Paper: products in the sample catalog. Live: whatever the connected account can trade (the broker's lists decide).
    private func offersDerivative(_ kind: InstrumentKind) -> Bool {
        guard instrument.kind == .stock || instrument.kind == .etf || instrument.kind == .index else { return false }
        if model.mode == .live { return live.capabilities(instrument.market)?.instrumentKinds.contains(kind) ?? false }
        return kind == .future ? model.catalog.hasFutures(instrument.id) : model.catalog.hasOptions(instrument.id)
    }

    @ViewBuilder private var derivativesLinks: some View {
        if offersDerivative(.future) || offersDerivative(.option) {
            VStack(spacing: 8) {
                if offersDerivative(.future) {
                    NavigationLink(value: FuturesRoute(underlying: instrument)) {
                        Label("Futures — choose expiry", systemImage: "calendar").frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("futuresLink")
                }
                if offersDerivative(.option) {
                    NavigationLink(value: OptionChainRoute(underlying: instrument)) {
                        Label("Option chain", systemImage: "square.grid.3x3").frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("optionChainLink")
                }
            }
        }
    }

    @ViewBuilder private var positionCard: some View {
        if let position = model.paper.positions.first(where: { $0.instrument.id == instrument.id }), let quote {
            GroupBox("Your position") {
                VStack(spacing: 6) {
                    LabeledValue(label: position.quantity > 0 ? "Long" : "Short", value: instrument.quantityDescription(abs(position.quantity)))
                    LabeledValue(label: "Average price", value: Format.price(position.averagePrice, tick: instrument.tickSize))
                    HStack {
                        Text("Unrealised P&L").foregroundStyle(.secondary)
                        Spacer()
                        PnLText(value: position.unrealizedPnL(mark: quote.last), currency: instrument.currency)
                    }
                    .font(.subheadline)
                }
            }
            .accessibilityIdentifier("positionCard")
        }
    }

    @ViewBuilder private var openOrders: some View {
        let orders = model.paper.orders.filter { $0.instrument.id == instrument.id && $0.status == .pending }
        if !orders.isEmpty {
            GroupBox("Open orders") {
                ForEach(orders) { order in
                    HStack {
                        Text("\(order.side.label) \(instrument.quantityDescription(order.quantity)) @ \(order.limitPrice.map { Format.price($0, tick: instrument.tickSize) } ?? "MKT")")
                            .font(.subheadline)
                        Spacer()
                        Button("Cancel", role: .destructive) { model.cancel(order) }
                            .buttonStyle(.borderless)
                    }
                }
            }
        }
    }

    private var practiceControls: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 8) {
                Text("Move the simulated \(instrument.underlyingSymbol ?? instrument.symbol) price to practise fills. Paper only.")
                    .font(.caption).foregroundStyle(.secondary)
                HStack {
                    ForEach([-1.0, -0.25, 0.25, 1.0], id: \.self) { pct in
                        Button(String(format: "%@%.2g%%", pct > 0 ? "+" : "", pct)) { model.nudge(instrument, percent: pct) }
                            .buttonStyle(.bordered)
                            .font(.caption.monospacedDigit())
                            .accessibilityIdentifier("nudge\(pct > 0 ? "Up" : "Down")\(abs(pct) == 1 ? "1" : "Small")")
                    }
                }
            }
        } label: {
            Label("Practice controls", systemImage: "slider.horizontal.3")
        }
    }

    @ViewBuilder private var contractDetails: some View {
        GroupBox("Details") {
            VStack(spacing: 6) {
                LabeledValue(label: "Exchange", value: instrument.exchange.displayName)
                LabeledValue(label: "Currency", value: instrument.currency.rawValue)
                LabeledValue(label: "Hours", value: instrument.schedule.hoursDescription)
                LabeledValue(label: "Tick size", value: Format.price(instrument.tickSize, tick: instrument.tickSize))
                if instrument.isDerivative {
                    LabeledValue(label: "Contract size", value: instrument.sizeDescription)
                    if let expiry = instrument.expiry {
                        LabeledValue(label: "Expiry", value: "\(Format.weekdayDay(expiry, in: instrument.timeZone)) \(Format.time(expiry, in: instrument.timeZone))")
                    }
                    if let margin = instrument.margin { LabeledValue(label: "Margin model", value: margin.label) }
                }
                LabeledValue(label: "Symbol", value: instrument.symbol)
            }
        }
    }
}

extension MarginSpec {
    var label: String {
        switch self {
        case .percentOfNotional(let rate): return "≈\(Format.strike(rate * 100))% of notional (est.)"
        case .fixedPerContract(let amount): return "≈\(Format.money(amount, .usd, fractionDigits: 0)) per contract (est.)"
        case .percentOfUnderlying(let rate): return "Short: ≈\(Format.strike(rate * 100))% of underlying (est.)"
        case .regT: return "Short: Cboe/Reg-T naked rule"
        }
    }
}
