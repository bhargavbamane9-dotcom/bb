import SwiftUI
import TradingCore

struct MarketsView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    @Binding var showSettings: Bool

    private var underlyings: [Instrument] { model.catalog.underlyings(in: model.market) }

    private struct ScheduleItem: Identifiable { let title: String; let schedule: MarketSchedule; var id: String { title } }

    private var schedules: [ScheduleItem] {
        model.market == .india
            ? [ScheduleItem(title: "NSE & BSE · stocks, F&O", schedule: .nse)]
            : [ScheduleItem(title: "NYSE / Nasdaq · stocks, options", schedule: .usEquity),
               ScheduleItem(title: "CME Globex · futures", schedule: .cmeGlobex)]
    }

    var body: some View {
        NavigationStack {
            List {
                if model.mode == .live {
                    liveSection
                }
                Section("Market hours") {
                    ForEach(schedules) { item in
                        MarketStatusRow(title: item.title, schedule: item.schedule, now: model.now)
                    }
                }
                Section("Indices") {
                    ForEach(underlyings.filter { $0.kind == .index }) { i in
                        NavigationLink(value: i) { QuoteRow(instrument: i) }
                    }
                }
                Section("Stocks & ETFs") {
                    ForEach(underlyings.filter { $0.kind == .stock || $0.kind == .etf }) { i in
                        NavigationLink(value: i) { QuoteRow(instrument: i) }
                    }
                }
                Section {
                    ForEach(underlyings.filter { model.catalog.hasFutures($0.id) }) { u in
                        NavigationLink(value: FuturesRoute(underlying: u)) {
                            ProductRow(title: "\(u.symbol) futures", subtitle: futuresSubtitle(u), systemImage: "calendar")
                        }
                        .accessibilityIdentifier("futures.\(u.symbol)")
                    }
                } header: { Text("Futures — choose a contract by expiry") }
                Section {
                    ForEach(underlyings.filter { model.catalog.hasOptions($0.id) }) { u in
                        NavigationLink(value: OptionChainRoute(underlying: u)) {
                            ProductRow(title: "\(u.symbol) options", subtitle: optionsSubtitle(u), systemImage: "square.grid.3x3")
                        }
                        .accessibilityIdentifier("options.\(u.symbol)")
                    }
                } header: { Text("Options — chain by strike and expiry") }
            }
            .navigationTitle("Markets")
            .standardToolbar(showSettings: $showSettings)
            .instrumentDestinations()
            .task(id: "\(model.mode.rawValue)|\(model.market.rawValue)") {
                guard model.mode == .live else { return }
                await live.trackQuotes(underlyings, market: model.market)
            }
        }
    }

    @ViewBuilder private var liveSection: some View {
        if let caps = live.capabilities(model.market) {
            Section("Your \(caps.broker.displayName) account") {
                LabeledValue(label: "Exchanges", value: caps.exchanges.map(\.displayName).joined(separator: ", "))
                LabeledValue(label: "Instruments", value: caps.instrumentKinds.map(\.label).joined(separator: ", "))
                LabeledValue(label: "Order types", value: caps.orderTypes.map(\.label).joined(separator: ", "))
            }
        } else {
            Section { LiveNotConnectedView(market: model.market, showSettings: $showSettings) }
        }
    }

    private func futuresSubtitle(_ u: Instrument) -> String {
        guard let first = model.catalog.futures(forUnderlying: u.id).first else { return "" }
        let count = model.catalog.futures(forUnderlying: u.id).count
        return "\(count) contracts · \(first.sizeDescription)"
    }

    private func optionsSubtitle(_ u: Instrument) -> String {
        guard let spec = model.catalog.optionsSpec(forUnderlying: u.id) else { return "" }
        let cycle = spec.dailyExpiries ? "daily + monthly" : (spec.weeklyWeekday != nil ? "weekly + monthly" : "monthly")
        let size = u.market == .india ? "lot \(spec.lotSize.lotSize(for: YearMonth(DayKey(model.now, in: u.timeZone))))" : "×\(Format.strike(spec.multiplier))"
        return "\(cycle) expiries · \(size) · strikes every \(Format.strike(spec.strikeInterval))"
    }
}

struct ProductRow: View {
    let title: String
    let subtitle: String
    let systemImage: String

    var body: some View {
        Label {
            VStack(alignment: .leading) {
                Text(title).font(.headline)
                Text(subtitle).font(.caption).foregroundStyle(.secondary)
            }
        } icon: { Image(systemName: systemImage) }
    }
}

struct MarketStatusRow: View {
    let title: String
    let schedule: MarketSchedule
    let now: Date

    var body: some View {
        let status = schedule.status(at: now)
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Circle().fill(status.isOpen ? Color.green : Color.gray).frame(width: 8, height: 8)
                Text(title).font(.subheadline.weight(.semibold))
                Spacer()
                Text(status.label).font(.caption).foregroundStyle(status.isOpen ? .green : .secondary)
            }
            Text(schedule.hoursDescription).font(.caption).foregroundStyle(.secondary)
            if let next = status.nextChange {
                Text("\(status.isOpen ? "Closes" : "Opens") \(Format.timestamp(next, in: schedule.timeZone)) · your time \(next.formatted(date: .abbreviated, time: .shortened))")
                    .font(.caption2).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
