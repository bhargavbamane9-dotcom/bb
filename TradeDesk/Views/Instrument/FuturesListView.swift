import SwiftUI
import TradingCore

/// Contracts of one futures product, one row per expiry.
struct FuturesListView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    let underlying: Instrument
    @State private var liveContracts: [Instrument] = []

    private var contracts: [Instrument] {
        model.mode == .live ? liveContracts : model.catalog.futures(forUnderlying: underlying.id)
    }

    var body: some View {
        List {
            Section {
                QuoteRow(instrument: underlying)
            } header: { Text("Underlying") }
            ForEach(productGroups, id: \.product) { group in
                Section {
                    ForEach(group.contracts) { contract in
                        NavigationLink(value: contract) {
                            VStack(alignment: .leading, spacing: 4) {
                                QuoteRow(instrument: contract)
                                if let expiry = contract.expiry {
                                    Text("Expires \(Format.weekdayDay(expiry, in: contract.timeZone)) · \(daysLeft(expiry)) · \(contract.sizeDescription)")
                                        .font(.caption2).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .accessibilityIdentifier("future.\(contract.symbol)")
                    }
                } header: {
                    Text("\(group.product) — by expiry")
                }
            }
            if contracts.isEmpty {
                Text(model.mode == .live ? "Your broker lists no futures for \(underlying.symbol), or your account can't trade futures." : "No contracts listed.")
                    .foregroundStyle(.secondary)
            }
        }
        .navigationTitle("\(underlying.symbol) futures")
        .task(id: model.mode) {
            guard model.mode == .live else { return }
            liveContracts = await live.futures(underlying: underlying)
            await live.trackQuotes([underlying] + liveContracts, market: underlying.market)
        }
    }

    private struct ProductGroup { let product: String; let contracts: [Instrument] }

    private var productGroups: [ProductGroup] {
        Dictionary(grouping: contracts, by: { $0.productCode ?? $0.symbol })
            .map { ProductGroup(product: $0.key, contracts: $0.value.sorted { ($0.expiry ?? .distantPast) < ($1.expiry ?? .distantPast) }) }
            .sorted { $0.product < $1.product }
    }

    private func daysLeft(_ expiry: Date) -> String {
        let days = Int(ceil(expiry.timeIntervalSince(model.now) / 86_400))
        return days <= 1 ? "expires within a day" : "\(days) days left"
    }
}
