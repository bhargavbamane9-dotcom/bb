import SwiftUI
import TradingCore

struct PortfolioView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    @Binding var showSettings: Bool

    var body: some View {
        NavigationStack {
            List {
                if model.mode == .paper {
                    ForEach(orderedCurrencies, id: \.self) { currency in
                        AccountSection(currency: currency)
                        PositionsSection(currency: currency)
                    }
                } else {
                    ForEach(Market.allCases) { market in
                        LiveAccountSection(market: market, showSettings: $showSettings)
                    }
                }
            }
            .navigationTitle("Portfolio")
            .standardToolbar(showSettings: $showSettings)
            .instrumentDestinations()
        }
    }

    /// Selected market's account first; INR and USD are always kept separate.
    private var orderedCurrencies: [Currency] {
        model.market == .india ? [.inr, .usd] : [.usd, .inr]
    }
}

struct AccountSection: View {
    @Environment(AppModel.self) private var model
    let currency: Currency

    var body: some View {
        let s = model.summary(currency)
        Section {
            HStack(alignment: .firstTextBaseline) {
                Text(Format.money(s.equity, currency)).font(.title2.bold().monospacedDigit())
                Spacer()
                PnLText(value: s.totalPnL, currency: currency, font: .subheadline)
            }
            .accessibilityIdentifier("equity.\(currency.rawValue)")
            LabeledValue(label: "Cash", value: Format.money(s.cash, currency))
            LabeledValue(label: "Margin blocked", value: Format.money(s.blockedMargin, currency))
            LabeledValue(label: "Held for open orders", value: Format.money(s.reservedForOrders, currency))
            LabeledValue(label: "Available to trade", value: Format.money(s.available, currency), emphasis: true)
            HStack { Text("Unrealised P&L").foregroundStyle(.secondary); Spacer(); PnLText(value: s.unrealizedPnL, currency: currency, font: .subheadline) }
                .font(.subheadline)
            HStack { Text("Realised P&L").foregroundStyle(.secondary); Spacer(); PnLText(value: s.realizedPnL, currency: currency, font: .subheadline) }
                .font(.subheadline)
        } header: {
            Text("\(currency.market.flag) \(currency.rawValue) paper account · started \(Format.money(s.startingBalance, currency, fractionDigits: 0))")
        } footer: {
            Text("Equity = cash + market value of stocks and options + open futures P&L. Brokerage, taxes and fees are not included.")
        }
    }
}

struct PositionsSection: View {
    @Environment(AppModel.self) private var model
    let currency: Currency

    var body: some View {
        let positions = model.paper.positions.filter { $0.instrument.currency == currency }
        Section("Open positions · \(currency.market.shortName)") {
            if positions.isEmpty {
                Text("No open positions").foregroundStyle(.secondary)
            }
            ForEach(positions) { position in
                NavigationLink(value: position.instrument) { PositionRow(position: position) }
            }
        }
    }
}

struct PositionRow: View {
    @Environment(AppModel.self) private var model
    let position: Position

    var body: some View {
        let i = position.instrument
        let mark = model.quote(for: i)?.last ?? position.averagePrice
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(i.displayName).font(.headline).lineLimit(1).minimumScaleFactor(0.7)
                Spacer()
                PnLText(value: position.unrealizedPnL(mark: mark), currency: i.currency, font: .subheadline)
            }
            Text("\(position.quantity > 0 ? "Long" : "Short") \(i.quantityDescription(abs(position.quantity))) · avg \(Format.price(position.averagePrice, tick: i.tickSize)) · LTP \(Format.price(mark, tick: i.tickSize))")
                .font(.caption.monospacedDigit())
            if i.isDerivative { Text(i.sizeDescription).font(.caption2).foregroundStyle(.secondary) }
        }
        .accessibilityIdentifier("position.\(i.symbol)")
    }
}

struct LiveAccountSection: View {
    @Environment(LiveTradingModel.self) private var live
    let market: Market
    @Binding var showSettings: Bool

    var body: some View {
        Section("\(market.flag) \(market.currency.rawValue) · \(live.capabilities(market)?.broker.displayName ?? "not connected")") {
            if !live.isConnected(market) {
                Button("Connect broker for \(market.displayName)") { showSettings = true }
            } else if let account = live.accounts[market] {
                if let equity = account.equity { LabeledValue(label: "Equity", value: Format.money(equity, account.currency), emphasis: true) }
                if let cash = account.cash { LabeledValue(label: "Cash", value: Format.money(cash, account.currency)) }
                if let bp = account.buyingPower { LabeledValue(label: "Available / buying power", value: Format.money(bp, account.currency)) }
                ForEach(account.positions) { p in
                    VStack(alignment: .leading) {
                        HStack {
                            Text(p.symbol).font(.headline)
                            Spacer()
                            if let pnl = p.unrealizedPnL { PnLText(value: pnl, currency: account.currency, font: .subheadline) }
                        }
                        Text("\(Format.strike(p.quantity)) @ \(Format.price(p.averagePrice))\(p.lastPrice.map { " · LTP \(Format.price($0))" } ?? "") · \(p.exchange)")
                            .font(.caption)
                    }
                }
                Text("As of \(account.asOf.formatted(date: .omitted, time: .standard)) from your broker").font(.caption2).foregroundStyle(.secondary)
            } else {
                ProgressView()
            }
        }
        .task(id: live.isConnected(market)) { await live.refreshAccount(market) }
    }
}
