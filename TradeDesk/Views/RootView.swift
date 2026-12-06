import SwiftUI
import TradingCore

struct RootView: View {
    @Environment(AppModel.self) private var model
    @State private var showSettings = false

    var body: some View {
        TabView {
            WatchlistView(showSettings: $showSettings)
                .tabItem { Label("Watchlist", systemImage: "star") }
            MarketsView(showSettings: $showSettings)
                .tabItem { Label("Markets", systemImage: "chart.line.uptrend.xyaxis") }
            OrdersView(showSettings: $showSettings)
                .tabItem { Label("Orders", systemImage: "list.bullet.rectangle") }
            PortfolioView(showSettings: $showSettings)
                .tabItem { Label("Portfolio", systemImage: "briefcase") }
        }
        .safeAreaInset(edge: .top, spacing: 0) { ModeBanner(mode: model.mode) }
        .sheet(isPresented: $showSettings) { SettingsView() }
        .overlay(alignment: .bottom) { ToastView() }
    }
}

struct ToastView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let toast = model.toast {
            Text(toast.text)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 14).padding(.vertical, 10)
                .background(toast.isError ? Color.red : Color.black.opacity(0.85), in: RoundedRectangle(cornerRadius: 12))
                .padding(.bottom, 60).padding(.horizontal)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .accessibilityIdentifier("toast")
                .task(id: toast.id) {
                    try? await Task.sleep(for: .seconds(4))
                    if model.toast?.id == toast.id { withAnimation { model.toast = nil } }
                }
        }
    }
}

/// Market switch (India / US) and settings, shared by every tab.
struct StandardToolbar: ViewModifier {
    @Environment(AppModel.self) private var model
    @Binding var showSettings: Bool

    func body(content: Content) -> some View {
        @Bindable var model = model
        content.toolbar {
            ToolbarItem(placement: .topBarLeading) {
                MarketPicker(market: $model.market)
            }
            ToolbarItem(placement: .topBarTrailing) {
                HStack(spacing: 8) {
                    ModeBadge(mode: model.mode)
                    Button { showSettings = true } label: { Image(systemName: "gearshape") }
                        .accessibilityLabel("Settings")
                        .accessibilityIdentifier("settingsButton")
                }
            }
        }
    }
}

extension View {
    func standardToolbar(showSettings: Binding<Bool>) -> some View {
        modifier(StandardToolbar(showSettings: showSettings))
    }

    func instrumentDestinations() -> some View {
        navigationDestination(for: Instrument.self) { InstrumentDetailView(instrument: $0) }
            .navigationDestination(for: FuturesRoute.self) { FuturesListView(underlying: $0.underlying) }
            .navigationDestination(for: OptionChainRoute.self) { OptionChainView(underlying: $0.underlying) }
    }
}

struct FuturesRoute: Hashable { let underlying: Instrument }
struct OptionChainRoute: Hashable { let underlying: Instrument }
