import SwiftUI
import TradingCore

/// The mandatory review before any order. Paper orders go to the on-device engine. Live orders require an explicit
/// acknowledgement every time and are sent through `OrderSubmissionCoordinator`, which never sends twice.
struct OrderReviewView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    let request: OrderRequest
    let onDone: () -> Void

    @State private var paperResult: Result<Order, Error>?
    @State private var isPlacing = false
    @State private var acknowledgedLive = false
    @State private var phase: OrderSubmissionCoordinator.Phase = .ready
    @State private var coordinator: OrderSubmissionCoordinator?
    @State private var liveEstimate: LiveOrderEstimate?

    private var i: Instrument { request.instrument }

    var body: some View {
        Form {
            Section {
                HStack {
                    ModeBadge(mode: model.mode)
                    Text(model.mode == .paper ? "Paper order — virtual money" : "LIVE order — real money")
                        .font(.headline)
                        .foregroundStyle(model.mode == .live ? .red : .primary)
                }
            }
            Section("Instrument") {
                Text(i.displayName).font(.headline)
                Text(i.contractDescription).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("reviewContractDescription")
            }
            Section("Order") {
                LabeledValue(label: "Side", value: request.side.label.uppercased(), emphasis: true)
                LabeledValue(label: "Type", value: request.type.label)
                if let limit = request.limitPrice {
                    LabeledValue(label: "Limit price", value: Format.money(limit, i.currency))
                }
                LabeledValue(label: "Quantity", value: i.quantityDescription(request.quantity), emphasis: true)
                if i.isDerivative {
                    LabeledValue(label: "Contract multiplier", value: i.sizeDescription)
                }
                LabeledValue(label: "Order ID", value: request.clientOrderID).font(.caption)
            }
            Section("Cost") {
                if model.mode == .paper {
                    if let preview = model.preview(request) { PreviewRows(preview: preview) }
                } else {
                    liveCostRows
                }
            }
            if model.mode == .paper {
                Section {} footer: {
                    Text("Paper orders fill against simulated prices. A buy limit never fills above its limit; a sell limit never fills below it.")
                }
            } else {
                liveSection
            }
        }
        // The paper action stays pinned at the bottom so it's reachable without scrolling on small phones.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if model.mode == .paper { paperActionBar }
        }
        .navigationTitle("Review order")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard model.mode == .live else { return }
            if coordinator == nil, let c = live.coordinator(for: request) {
                coordinator = c
                phase = c.phase
                c.onChange = { phase = $0 }
            }
            liveEstimate = await live.estimate(request)
        }
    }

    // MARK: Paper

    private var paperActionBar: some View {
        VStack(spacing: 8) {
            switch paperResult {
            case nil:
                Button {
                    guard !isPlacing else { return }
                    isPlacing = true
                    paperResult = model.placePaperOrder(request)
                } label: {
                    Text("Place paper order").frame(maxWidth: .infinity).font(.headline)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .tint(request.side == .buy ? .green : .red)
                .disabled(isPlacing || !(model.preview(request)?.canSubmit ?? false))
                .accessibilityIdentifier("placeOrderButton")
            case .success(let order)?:
                let current = model.paper.orders.first { $0.id == order.id } ?? order
                Label(statusText(current), systemImage: current.status == .filled ? "checkmark.circle.fill" : "clock")
                    .foregroundStyle(current.status == .filled ? .green : .orange)
                    .font(.subheadline.weight(.semibold))
                    .accessibilityIdentifier("orderResult")
                Button(action: onDone) { Text("Done").frame(maxWidth: .infinity).font(.headline) }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .accessibilityIdentifier("doneButton")
            case .failure(let error)?:
                Label(error.localizedDescription, systemImage: "xmark.octagon").foregroundStyle(.red).font(.subheadline)
                Button("Back to ticket") { paperResult = nil; isPlacing = false }
            }
        }
        .padding(.horizontal)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity)
        .background(.bar)
    }

    private func statusText(_ order: Order) -> String {
        switch order.status {
        case .filled: return "Filled at \(Format.money(order.fillPrice ?? 0, order.currency))"
        case .pending: return order.statusMessage ?? "Open — waiting for the price to reach your limit"
        default: return order.status.label + (order.statusMessage.map { ": \($0)" } ?? "")
        }
    }

    // MARK: Live

    @ViewBuilder private var liveCostRows: some View {
        let quote = model.quote(for: i)
        let price = quote.map { FillRules.estimatedPrice(side: request.side, type: request.type, limitPrice: request.limitPrice, quote: $0) }
        if let price {
            LabeledValue(label: "Est. execution price", value: Format.price(price, tick: i.tickSize))
            LabeledValue(label: "Estimated value", value: Format.money(price * Decimal(request.quantity) * i.unitsPerContract, i.currency), emphasis: true)
        }
        if let e = liveEstimate {
            if let premium = e.premium { LabeledValue(label: "Premium", value: Format.money(premium, i.currency)) }
            if let margin = e.margin { LabeledValue(label: e.source == "broker" ? "Margin (from broker)" : "Margin (est.)", value: Format.money(margin, i.currency), emphasis: true) }
            if let charges = e.charges { LabeledValue(label: "Charges (from broker)", value: Format.money(charges, i.currency)) }
            if let available = e.availableFunds { LabeledValue(label: "Available at broker", value: Format.money(available, i.currency)) }
            ForEach(e.notes ?? [], id: \.self) { Text($0).font(.caption).foregroundStyle(.secondary) }
        } else {
            Text("Fetching margin from your broker…").font(.caption).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private var liveSection: some View {
        Section {
            switch phase {
            case .ready:
                Toggle("I have reviewed this LIVE order. It will be sent to my broker with real money.", isOn: $acknowledgedLive)
                    .accessibilityIdentifier("liveAcknowledge")
                Button(role: .destructive) {
                    Task { await coordinator?.submit() }
                } label: {
                    Text("Place LIVE order").frame(maxWidth: .infinity).font(.headline)
                }
                .buttonStyle(.borderedProminent)
                .disabled(!acknowledgedLive || coordinator == nil)
                .accessibilityIdentifier("placeLiveOrderButton")
            case .submitting:
                ProgressView("Sending to broker…")
            case .submitted(let status):
                Label("Placed with broker · order \(status.brokerOrderID) · \(status.state.rawValue)", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(.green)
                    .onAppear { live.record(request, status: status) }
                Button("Done", action: onDone).frame(maxWidth: .infinity)
            case .rejected(let message):
                Label(message, systemImage: "xmark.octagon").foregroundStyle(.red)
                Text("Nothing was placed. Close this ticket and start a new one to try again.").font(.caption)
            case .outcomeUnknown(let message):
                Label("Connection lost while sending. The order may or may not have reached your broker.", systemImage: "wifi.exclamationmark")
                    .foregroundStyle(.orange)
                Text(message).font(.caption).foregroundStyle(.secondary)
                Button("Check order status with broker") { Task { await coordinator?.reconcile() } }
                    .accessibilityIdentifier("checkStatusButton")
            case .reconciling:
                ProgressView("Checking with your broker before allowing a retry…")
            case .safeToRetry:
                Label("Your broker confirms it did not receive this order.", systemImage: "checkmark.shield")
                Toggle("Send it again (same order ID, so it can't be duplicated)", isOn: $acknowledgedLive)
                Button(role: .destructive) {
                    Task { await coordinator?.submit() }
                } label: {
                    Text("Retry LIVE order").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(!acknowledgedLive)
            }
        } footer: {
            Text("Every live order needs this review. If the connection drops, the app asks your broker for this order ID before any retry, so one tap can't create two orders.")
        }
        .onChange(of: phase) { _, newPhase in
            if newPhase == .safeToRetry { acknowledgedLive = false }
        }
    }
}
