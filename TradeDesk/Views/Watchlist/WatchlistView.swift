import SwiftUI
import TradingCore

struct WatchlistView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    @Binding var showSettings: Bool
    @State private var query = ""
    @State private var liveResults: [Instrument] = []

    private var items: [WatchlistItem] { model.watchlist.filter { $0.instrument.market == model.market } }
    private var isLiveDisconnected: Bool { model.mode == .live && !live.isConnected(model.market) }

    private var results: [Instrument] {
        model.mode == .live ? liveResults : Array(model.catalog.search(query, market: model.market).prefix(40))
    }

    var body: some View {
        NavigationStack {
            Group {
                if isLiveDisconnected {
                    LiveNotConnectedView(market: model.market, showSettings: $showSettings)
                } else if !query.isEmpty {
                    searchResults
                } else if items.isEmpty {
                    ContentUnavailableView("Your \(model.market.shortName) watchlist is empty",
                                           systemImage: "star",
                                           description: Text("Search above and tap ☆ to save stocks, futures or options."))
                } else {
                    watchlist
                }
            }
            .navigationTitle("Watchlist")
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: model.market == .india ? "Search NSE/BSE: RELIANCE, NIFTY…" : "Search US: AAPL, SPY, ES…")
            .autocorrectionDisabled()
            .textInputAutocapitalization(.characters)
            .standardToolbar(showSettings: $showSettings)
            .instrumentDestinations()
            .task(id: "\(query)|\(model.mode.rawValue)|\(model.market.rawValue)") {
                guard model.mode == .live, !query.isEmpty else { return }
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled else { return }
                liveResults = await live.search(query, market: model.market)
            }
            .task(id: "\(model.mode.rawValue)|\(model.market.rawValue)|\(items.count)") {
                guard model.mode == .live else { return }
                await live.trackQuotes(items.map(\.instrument), market: model.market)
            }
        }
    }

    private var watchlist: some View {
        List {
            Section {
                ForEach(items) { item in
                    NavigationLink(value: item.instrument) { QuoteRow(instrument: item.instrument) }
                }
                .onDelete { model.removeFromWatchlist(at: $0, in: model.market) }
                .onMove { model.moveWatchlist(from: $0, to: $1, in: model.market) }
            } header: {
                // Edit lives here rather than in a bottom toolbar, which would sit under the tab bar.
                HStack {
                    Text("\(model.market.flag) \(model.market.shortName)")
                    Spacer()
                    EditButton().textCase(nil).font(.subheadline)
                }
            } footer: {
                Text("Saved on this iPhone. Swipe left to remove; tap Edit to reorder.")
            }
        }
    }

    private var searchResults: some View {
        List {
            if results.isEmpty {
                Text("No matches in \(model.market.displayName).").foregroundStyle(.secondary)
            }
            ForEach(results) { instrument in
                HStack {
                    NavigationLink(value: instrument) { QuoteRow(instrument: instrument) }
                    Button {
                        model.toggleWatch(instrument)
                    } label: {
                        Image(systemName: model.isWatched(instrument) ? "star.fill" : "star")
                            .foregroundStyle(.yellow)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("watch.\(instrument.symbol)")
                    .accessibilityLabel(model.isWatched(instrument) ? "Remove from watchlist" : "Add to watchlist")
                }
            }
        }
        .listStyle(.plain)
    }
}
