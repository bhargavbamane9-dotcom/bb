import SwiftUI
import TradingCore

/// Asks which broker you use for each market, then connects through your backend (which holds the broker's secrets).
struct ConnectBrokerView: View {
    var body: some View {
        Form {
            Section {
                Text("Your broker's API key and secret stay on **your backend** (see `backend/` in the project). This iPhone stores only the backend's address and an app token, in the Keychain.")
                    .font(.footnote)
            }
            ForEach(Market.allCases) { market in
                BrokerMarketSection(market: market)
            }
        }
        .navigationTitle("Connect broker")
    }
}

struct BrokerMarketSection: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    @Environment(\.openURL) private var openURL
    let market: Market

    @State private var broker: BrokerID?
    @State private var backendURL = ""
    @State private var token = ""

    var body: some View {
        Section {
            Picker("Which broker do you use?", selection: $broker) {
                Text("Choose…").tag(BrokerID?.none)
                ForEach(BrokerID.brokers(for: market)) { b in
                    Text(b.isImplemented ? b.displayName : "\(b.displayName) — not yet supported").tag(BrokerID?.some(b))
                }
            }
            .accessibilityIdentifier("brokerPicker.\(market.rawValue)")

            if let broker {
                Text(broker.apiScope).font(.caption).foregroundStyle(.secondary)
                Link("Official API documentation", destination: broker.docsURL).font(.caption)
                if broker.isImplemented {
                    TextField("Backend URL (https://…)", text: $backendURL)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("App token (from backend .env)", text: $token)
                    Button(live.isConnected(market) ? "Reconnect" : "Connect") {
                        let selection = BrokerSelection(broker: broker, backendURL: backendURL.trimmingCharacters(in: .whitespaces))
                        Task {
                            await live.connect(market: market, selection: selection, token: token)
                            if live.isConnected(market) {
                                model.settings.setBroker(selection, for: market)
                                token = ""
                            }
                        }
                    }
                    .disabled(backendURL.isEmpty)
                    if broker == .zerodha, let url = URL(string: backendURL.trimmingCharacters(in: .whitespaces) + "/v1/auth/kite/login") {
                        Button("Log in to Kite (needed once a day)") { openURL(url) }
                            .font(.footnote)
                    }
                } else {
                    Text("An adapter for \(broker.displayName) hasn't been built yet. It must be written from \(broker.displayName)'s official API documentation (linked above) and added to the backend. Paper trading works without it.")
                        .font(.footnote).foregroundStyle(.orange)
                }
            }
            connectionStatus
        } header: {
            Text("\(market.flag) \(market.displayName)")
        }
        .onAppear {
            if broker == nil, let selection = live.selection(market) ?? model.settings.broker(for: market) {
                broker = selection.broker
                backendURL = selection.backendURL
            }
        }
    }

    @ViewBuilder private var connectionStatus: some View {
        switch live.connection(market) {
        case .notConfigured:
            EmptyView()
        case .connecting:
            ProgressView("Checking what your account supports…")
        case .failed(let message):
            Label(message, systemImage: "xmark.octagon").font(.footnote).foregroundStyle(.red)
        case .connected(let caps):
            VStack(alignment: .leading, spacing: 4) {
                Label("Connected · \(caps.environment.uppercased())\(caps.accountLabel.map { " · \($0)" } ?? "")", systemImage: "checkmark.seal.fill")
                    .foregroundStyle(.green)
                Text("Enabled for your account:").font(.caption.weight(.semibold))
                Text("Exchanges: \(caps.exchanges.map(\.displayName).joined(separator: ", "))").font(.caption)
                Text("Instruments: \(caps.instrumentKinds.map(\.label).joined(separator: ", "))").font(.caption)
                Text("Order types: \(caps.orderTypes.map(\.label).joined(separator: ", "))").font(.caption)
                ForEach(InstrumentKind.allCases, id: \.self) { kind in
                    if caps.instrumentKinds.contains(kind) {
                        Text("\(kind.label) prices: \(caps.dataSource(for: kind)?.label ?? "NO DATA")\(caps.marketDataDetail[kind.rawValue].map { " (\($0))" } ?? "")")
                            .font(.caption)
                    }
                }
                if let expiry = caps.sessionExpiresAt {
                    Text("Broker session valid until \(expiry.formatted(date: .abbreviated, time: .shortened))").font(.caption2)
                }
                ForEach(caps.notes, id: \.self) { Text("• \($0)").font(.caption2).foregroundStyle(.secondary) }
            }
            Button("Disconnect", role: .destructive) {
                live.disconnect(market)
                model.settings.setBroker(nil, for: market)
            }
        }
    }
}
