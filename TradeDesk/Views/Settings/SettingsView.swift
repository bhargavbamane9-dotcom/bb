import SwiftUI
import TradingCore

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    @Environment(\.dismiss) private var dismiss
    @State private var confirmLive = false
    @State private var confirmReset = false

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            Form {
                Section {
                    Picker("Mode", selection: Binding(
                        get: { model.mode },
                        set: { newValue in
                            if newValue == .live { confirmLive = true } else { model.mode = .paper }
                        })) {
                        Text("Paper").tag(TradingMode.paper)
                        Text("Live").tag(TradingMode.live)
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("modePicker")
                    ModeBanner(mode: model.mode).listRowInsets(EdgeInsets())
                } header: {
                    Text("Trading mode")
                } footer: {
                    Text("Paper uses virtual INR and USD balances and simulated prices. Live sends real orders to your broker. The app always starts in Paper.")
                }

                Section("Live trading") {
                    NavigationLink {
                        ConnectBrokerView()
                    } label: {
                        Label("Connect broker", systemImage: "link")
                    }
                    .accessibilityIdentifier("connectBrokerLink")
                    ForEach(Market.allCases) { market in
                        LabeledValue(label: "\(market.flag) \(market.shortName)", value: connectionText(market))
                    }
                }

                Section {
                    Toggle("Practise outside market hours", isOn: $model.settings.simulation.practiceOutsideMarketHours)
                    Picker("Simulated speed", selection: $model.settings.simulation.marketMinutesPerTick) {
                        Text("Calm").tag(0.25)
                        Text("Normal").tag(1.0)
                        Text("Fast").tag(5.0)
                    }
                    Button("Reset paper accounts", role: .destructive) { confirmReset = true }
                } header: {
                    Text("Paper trading")
                } footer: {
                    Text("Starting balances: \(Format.money(PaperAccountState.defaultINR, .inr, fractionDigits: 0)) and \(Format.money(PaperAccountState.defaultUSD, .usd, fractionDigits: 0)), kept separate. With practice outside hours off, paper orders only fill while the real exchange is open.")
                }

                Section("Price labels") {
                    Label { Text("**SIMULATED** — generated on this phone for practice. Random, not real and not a forecast.") } icon: { Circle().fill(.orange).frame(width: 10) }
                    Label { Text("**DELAYED** — real exchange prices, typically 15 minutes old (or an indicative feed).") } icon: { Circle().fill(.yellow).frame(width: 10) }
                    Label { Text("**LIVE** — real-time prices from your connected broker's feed.") } icon: { Circle().fill(.green).frame(width: 10) }
                }
                .font(.footnote)

                Section("Important") {
                    Text("This app is a tool for practice and order entry. It does not predict prices or give investment advice. Futures and options are leveraged: losses can exceed the money you put in. Contract sizes and margins shown in Paper mode are estimates based on exchange specifications as of December 2026; your broker's figures are binding.")
                        .font(.footnote)
                }
            }
            .navigationTitle("Settings")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .confirmationDialog("Switch to LIVE trading?", isPresented: $confirmLive, titleVisibility: .visible) {
                Button("Switch to Live", role: .destructive) { model.mode = .live }
                Button("Stay in Paper", role: .cancel) {}
            } message: {
                Text("Live mode shows only real broker prices and every order you confirm uses real money.")
            }
            .confirmationDialog("Reset paper accounts?", isPresented: $confirmReset, titleVisibility: .visible) {
                Button("Reset balances, orders and positions", role: .destructive) { model.resetPaperAccount() }
            } message: {
                Text("Your watchlist is kept.")
            }
        }
    }

    private func connectionText(_ market: Market) -> String {
        switch live.connection(market) {
        case .notConfigured: return "Not connected"
        case .connecting: return "Connecting…"
        case .connected(let caps): return "\(caps.broker.displayName) (\(caps.environment))"
        case .failed: return "Connection failed"
        }
    }
}
