import SwiftUI
import TradingCore

extension TradingMode {
    var tint: Color { self == .paper ? .orange : .red }
    var bannerText: String {
        self == .paper ? "PAPER TRADING · virtual money · simulated prices" : "LIVE TRADING · real money · real orders"
    }
}

extension PriceSource {
    var tint: Color {
        switch self {
        case .simulated: return .orange
        case .delayed: return .yellow
        case .live: return .green
        }
    }
}

/// Always-visible strip that makes Paper and Live impossible to confuse.
struct ModeBanner: View {
    let mode: TradingMode

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: mode == .paper ? "graduationcap.fill" : "bolt.fill")
            Text(mode.bannerText).lineLimit(1).minimumScaleFactor(0.7)
        }
        .font(.caption.weight(.bold))
        .foregroundStyle(.white)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 5)
        .background(mode.tint)
        .accessibilityIdentifier("modeBanner")
    }
}

struct ModeBadge: View {
    let mode: TradingMode
    var body: some View {
        Text(mode.label)
            .font(.caption2.weight(.heavy))
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(mode.tint, in: Capsule())
            .foregroundStyle(.white)
    }
}

struct SourceBadge: View {
    let quote: Quote

    var body: some View {
        Text(quote.sourceLabel)
            .font(.caption2.weight(.bold))
            .padding(.horizontal, 5).padding(.vertical, 1)
            .background(quote.source.tint.opacity(0.2), in: Capsule())
            .overlay(Capsule().stroke(quote.source.tint, lineWidth: 1))
            .foregroundStyle(quote.source.tint == .yellow ? Color.primary : quote.source.tint)
            .accessibilityLabel("Price source \(quote.sourceLabel)")
    }
}

/// The context every quote carries: exchange · currency · market hours (+ open/closed) · timestamp · source.
struct QuoteMetaView: View {
    let instrument: Instrument
    let quote: Quote?
    let status: MarketStatus

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Text("\(instrument.exchange.displayName) · \(instrument.currency.rawValue) · \(instrument.schedule.shortHours)")
                Text(status.isOpen ? "Open" : "Closed")
                    .foregroundStyle(status.isOpen ? .green : .secondary)
            }
            HStack(spacing: 6) {
                if let quote {
                    Text(Format.timestamp(quote.timestamp, in: instrument.timeZone)).monospacedDigit()
                    SourceBadge(quote: quote)
                } else {
                    Text("No price")
                }
            }
        }
        .font(.caption2)
        .foregroundStyle(.secondary)
    }
}

struct ChangeText: View {
    let quote: Quote
    let tick: Decimal

    var body: some View {
        let up = quote.change >= 0
        Text("\(up ? "+" : "")\(Format.price(quote.change, tick: tick)) (\(Format.percent(quote.changePercent)))")
            .font(.caption.monospacedDigit())
            .foregroundStyle(quote.change == 0 ? Color.secondary : (up ? Color.green : Color.red))
    }
}

struct PnLText: View {
    let value: Decimal
    let currency: Currency
    var font: Font = .body

    var body: some View {
        Text(Format.signedMoney(value, currency))
            .font(font.monospacedDigit())
            .foregroundStyle(value == 0 ? Color.primary : (value > 0 ? Color.green : Color.red))
    }
}

struct MarketPicker: View {
    @Binding var market: Market

    var body: some View {
        Picker("Market", selection: $market) {
            ForEach(Market.allCases) { m in
                Text("\(m.flag) \(m.shortName)").tag(m)
            }
        }
        .pickerStyle(.segmented)
        .frame(width: 150)
        .accessibilityIdentifier("marketPicker")
    }
}

/// One-line row used in lists: symbol/name on the left, price/change on the right, meta underneath.
struct QuoteRow: View {
    @Environment(AppModel.self) private var model
    let instrument: Instrument

    var body: some View {
        let quote = model.quote(for: instrument)
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(instrument.displayName).font(.headline).lineLimit(1).minimumScaleFactor(0.7)
                    Text(instrument.kind == .stock || instrument.kind == .etf || instrument.kind == .index ? instrument.name : instrument.kind.label)
                        .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 1) {
                    if let quote {
                        Text(Format.price(quote.last, tick: instrument.tickSize)).font(.headline.monospacedDigit())
                        ChangeText(quote: quote, tick: instrument.tickSize)
                    } else {
                        Text("—").font(.headline)
                    }
                }
            }
            QuoteMetaView(instrument: instrument, quote: quote, status: model.marketStatus(for: instrument))
        }
        .padding(.vertical, 2)
        .accessibilityIdentifier("quoteRow.\(instrument.symbol)")
    }
}

struct LabeledValue: View {
    let label: String
    let value: String
    var emphasis = false

    var body: some View {
        HStack {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value).monospacedDigit().fontWeight(emphasis ? .semibold : .regular).multilineTextAlignment(.trailing)
        }
        .font(.subheadline)
    }
}

/// Shown in Live mode when the selected market has no broker connected.
struct LiveNotConnectedView: View {
    let market: Market
    @Binding var showSettings: Bool

    var body: some View {
        ContentUnavailableView {
            Label("No broker connected for \(market.displayName)", systemImage: "link.badge.plus")
        } description: {
            Text("Live mode shows only real prices and real orders from your broker. Connect a broker, or switch back to Paper.")
        } actions: {
            Button("Connect broker") { showSettings = true }.buttonStyle(.borderedProminent)
        }
    }
}
