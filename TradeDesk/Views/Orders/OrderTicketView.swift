import SwiftUI
import TradingCore

/// Order entry. The ticket gets one client order ID when it opens; that ID follows the order through review and
/// submission, so repeated taps or retries can never create a second order.
struct OrderTicketView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    @Environment(\.dismiss) private var dismiss

    let instrument: Instrument
    @State private var side: OrderSide
    @State private var type: OrderType = .market
    @State private var quantity = 1
    @State private var limitText = ""
    @State private var clientOrderID = OrderRequest.newClientOrderID()
    @State private var showReview = false

    init(instrument: Instrument, initialSide: OrderSide) {
        self.instrument = instrument
        _side = State(initialValue: initialSide)
    }

    private var quote: Quote? { model.quote(for: instrument) }
    private var tick: Decimal { instrument.tick(at: limitPrice ?? quote?.last ?? 0) }
    private var limitPrice: Decimal? { Decimal(string: limitText.replacingOccurrences(of: ",", with: "."), locale: Locale(identifier: "en_US_POSIX")) }

    private var allowedTypes: [OrderType] {
        if model.mode == .live, let caps = live.capabilities(instrument.market) {
            return OrderType.allCases.filter { caps.supports($0) }
        }
        return OrderType.allCases
    }

    var request: OrderRequest {
        OrderRequest(clientOrderID: clientOrderID, instrument: instrument, side: side, type: type,
                     quantity: quantity, limitPrice: type == .limit ? limitPrice : nil)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            ModeBadge(mode: model.mode)
                            Text(instrument.displayName).font(.headline)
                        }
                        Text(instrument.contractDescription).font(.caption).foregroundStyle(.secondary)
                        if let quote {
                            HStack(spacing: 14) {
                                Text("Last \(Format.price(quote.last, tick: instrument.tickSize))").fontWeight(.semibold)
                                Text("Bid \(Format.price(quote.bid, tick: instrument.tickSize))")
                                Text("Ask \(Format.price(quote.ask, tick: instrument.tickSize))")
                            }
                            .font(.subheadline.monospacedDigit())
                        }
                        QuoteMetaView(instrument: instrument, quote: quote, status: model.marketStatus(for: instrument))
                    }
                }

                Section("Order") {
                    Picker("Side", selection: $side) {
                        ForEach(OrderSide.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("sidePicker")

                    Picker("Type", selection: $type) {
                        ForEach(allowedTypes, id: \.self) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("typePicker")

                    Stepper(value: $quantity, in: 1...10_000) {
                        VStack(alignment: .leading) {
                            Text("Quantity: \(instrument.quantityDescription(quantity))").monospacedDigit()
                            if instrument.isDerivative {
                                Text(instrument.sizeDescription).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .accessibilityIdentifier("quantityStepper")

                    if type == .limit {
                        HStack {
                            Text("Limit \(instrument.currency.symbol)")
                            TextField("Price", text: $limitText)
                                .keyboardType(.decimalPad)
                                .multilineTextAlignment(.trailing)
                                .monospacedDigit()
                                .accessibilityIdentifier("limitPriceField")
                            Stepper("", onIncrement: { adjustLimit(by: 1) }, onDecrement: { adjustLimit(by: -1) })
                                .labelsHidden()
                        }
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack {
                                quickLimit("Bid −1%", id: "limitBidMinus1") { quote.map { $0.bid * Decimal(string: "0.99")! } }
                                quickLimit("Bid", id: "limitBid") { quote?.bid }
                                quickLimit("Last", id: "limitLast") { quote?.last }
                                quickLimit("Ask", id: "limitAsk") { quote?.ask }
                                quickLimit("Ask +1%", id: "limitAskPlus1") { quote.map { $0.ask * Decimal(string: "1.01")! } }
                            }
                        }
                        Text(side == .buy
                             ? "A buy limit fills only at or below your price."
                             : "A sell limit fills only at or above your price.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }

                Section("Estimate") {
                    estimate
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 6) {
                    Button {
                        showReview = true
                    } label: {
                        Text("Review \(side.label.lowercased()) order").frame(maxWidth: .infinity).font(.headline)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .tint(side == .buy ? .green : .red)
                    .disabled(!isValid)
                    .accessibilityIdentifier("reviewOrderButton")
                    Text("Nothing is sent until you confirm on the next screen.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                .padding(.horizontal)
                .padding(.vertical, 10)
                .background(.bar)
            }
            .navigationTitle("\(side.label) \(instrument.productCode ?? instrument.symbol)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
            .navigationDestination(isPresented: $showReview) {
                OrderReviewView(request: request, onDone: { dismiss() })
            }
            .onAppear {
                if limitText.isEmpty, let last = quote?.last { setLimit(last) }
            }
            .task(id: model.mode) {
                guard model.mode == .live else { return }
                await live.trackQuotes([instrument], market: instrument.market)
            }
        }
    }

    private var isValid: Bool {
        guard quote != nil, quantity >= 1 else { return false }
        if type == .limit { return (limitPrice ?? 0) > 0 }
        return true
    }

    @ViewBuilder private var estimate: some View {
        if model.mode == .paper, let preview = model.preview(request) {
            PreviewRows(preview: preview)
        } else if let quote {
            let price = FillRules.estimatedPrice(side: side, type: type, limitPrice: request.limitPrice, quote: quote)
            LabeledValue(label: "Estimated value", value: Format.money(price * Decimal(quantity) * instrument.unitsPerContract, instrument.currency))
            Text("Margin and charges are confirmed by your broker on the review screen.").font(.caption).foregroundStyle(.secondary)
        } else {
            Text("Waiting for a price…").foregroundStyle(.secondary)
        }
    }

    private func quickLimit(_ title: String, id: String, value: @escaping () -> Decimal?) -> some View {
        Button(title) { if let v = value() { setLimit(v) } }
            .buttonStyle(.bordered)
            .font(.caption)
            .accessibilityIdentifier(id)
    }

    private func setLimit(_ value: Decimal) {
        let t = instrument.tick(at: value)
        limitText = NSDecimalNumber(decimal: value.roundedToTick(t)).stringValue
    }

    private func adjustLimit(by ticks: Int) {
        let base = limitPrice ?? quote?.last ?? 0
        setLimit(max(tick, base.roundedToTick(tick) + Decimal(ticks) * tick))
    }
}

/// Value, margin / premium and funds rows shared by the ticket and the review screen.
struct PreviewRows: View {
    let preview: OrderPreview

    var body: some View {
        let c = preview.currency
        LabeledValue(label: "Est. execution price", value: Format.price(preview.estimatedPrice, tick: preview.instrument.tickSize))
        if preview.instrument.isDerivative {
            LabeledValue(label: "Contract multiplier", value: preview.instrument.sizeDescription)
            LabeledValue(label: "Units", value: "\(preview.units) × \(Format.strike(preview.instrument.multiplier)) = \(Format.strike(Decimal(preview.units) * preview.instrument.multiplier))")
        }
        LabeledValue(label: "Estimated value", value: Format.money(preview.estimatedValue, c), emphasis: true)
        if let premium = preview.premium {
            LabeledValue(label: preview.request.side == .buy ? "Premium payable" : "Premium receivable", value: Format.money(premium, c))
        }
        if let margin = preview.margin {
            LabeledValue(label: "Margin required (est.)", value: Format.money(margin, c), emphasis: true)
        }
        if preview.instrument.kind == .stock || preview.instrument.kind == .etf {
            LabeledValue(label: preview.request.side == .buy ? "Cash required" : "Cash received (est.)", value: Format.money(preview.estimatedValue, c))
        }
        if preview.closingQuantity > 0 {
            LabeledValue(label: "Closes existing position", value: preview.instrument.quantityDescription(preview.closingQuantity))
        }
        LabeledValue(label: "Available (\(c.rawValue) paper)", value: Format.money(preview.availableFunds, c))
        ForEach(preview.warnings, id: \.self) { warning in
            Label(warning, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(.orange)
        }
        if let reason = preview.blockingReason {
            Label(reason, systemImage: "xmark.octagon").font(.caption).foregroundStyle(.red)
                .accessibilityIdentifier("blockingReason")
        }
    }
}
