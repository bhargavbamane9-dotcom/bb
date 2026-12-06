import SwiftUI
import TradingCore

/// Calls on the left, puts on the right, grouped by strike for the selected expiry. Tap a price to trade that contract.
struct OptionChainView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveTradingModel.self) private var live
    let underlying: Instrument
    @State private var selectedExpiry: Date?
    @State private var center: Decimal?
    @State private var ticket: TicketContext?
    @State private var liveChain: LiveOptionChain?

    private var paperExpiries: [ContractExpiry] { model.optionExpiries(for: underlying) }

    private struct ExpiryChip: Identifiable { let date: Date; let monthly: Bool; var id: Date { date } }

    private var expiries: [ExpiryChip] {
        if model.mode == .live { return (liveChain?.expiries ?? []).map { ExpiryChip(date: $0, monthly: false) } }
        return paperExpiries.map { ExpiryChip(date: $0.date, monthly: $0.isMonthly) }
    }

    private var rows: [OptionChainRow] {
        if model.mode == .live { return liveChain?.rows ?? [] }
        guard let date = selectedExpiry ?? paperExpiries.first?.date,
              let expiry = paperExpiries.first(where: { $0.date == date }) else { return [] }
        let mid = center ?? model.quote(for: underlying)?.last ?? 0
        return model.catalog.optionChain(underlyingID: underlying.id, expiry: expiry, centerPrice: mid, strikesEachSide: 10)
    }

    var body: some View {
        let spot = model.quote(for: underlying)?.last
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                QuoteRow(instrument: underlying)
                expiryPicker
                if let first = rows.first {
                    Text(underlying.market == .india
                         ? "Prices per unit · lot size \(first.call.lotSize) · tap a price to trade"
                         : "Prices per share · 1 contract = ×\(Format.strike(first.call.multiplier)) · tap a price to trade")
                        .font(.caption).foregroundStyle(.secondary)
                }
                header
            }
            .padding(.horizontal)
            .padding(.bottom, 4)
            ScrollViewReader { proxy in
                List(rows) { row in
                    ChainRowView(row: row, spot: spot) { instrument in
                        ticket = TicketContext(instrument: instrument, side: .buy)
                    }
                    .id(row.strike)
                    .listRowInsets(EdgeInsets(top: 2, leading: 8, bottom: 2, trailing: 8))
                }
                .listStyle(.plain)
                .onAppear {
                    if let spot, let nearest = rows.min(by: { abs($0.strike - spot) < abs($1.strike - spot) }) {
                        proxy.scrollTo(nearest.strike, anchor: .center)
                    }
                }
            }
        }
        .navigationTitle("\(underlying.symbol) options")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $ticket) { OrderTicketView(instrument: $0.instrument, initialSide: $0.side) }
        .onAppear {
            if center == nil { center = model.quote(for: underlying)?.last }
            if selectedExpiry == nil { selectedExpiry = paperExpiries.first?.date }
        }
        .task(id: "\(model.mode.rawValue)|\(selectedExpiry?.timeIntervalSince1970 ?? 0)") {
            guard model.mode == .live else { return }
            liveChain = await live.optionChain(underlying: underlying, expiry: selectedExpiry)
            if selectedExpiry == nil { selectedExpiry = liveChain?.expiry }
            let instruments = [underlying] + (liveChain?.rows ?? []).flatMap { [$0.call, $0.put] }
            await live.trackQuotes(instruments, market: underlying.market)
        }
    }

    private var expiryPicker: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(expiries) { e in
                    let selected = e.date == (selectedExpiry ?? expiries.first?.date)
                    Button {
                        selectedExpiry = e.date
                        center = model.quote(for: underlying)?.last
                    } label: {
                        VStack(spacing: 0) {
                            Text(Format.day(e.date, in: underlying.timeZone)).font(.caption.weight(.semibold))
                            Text(model.mode == .live ? "Expiry" : (e.monthly ? "Monthly" : "Weekly")).font(.caption2)
                        }
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(selected ? Color.accentColor : Color.secondary.opacity(0.15), in: Capsule())
                        .foregroundStyle(selected ? Color.white : Color.primary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("expiry.\(Format.day(e.date, in: underlying.timeZone))")
                }
            }
        }
    }

    private var header: some View {
        HStack {
            Text("CALLS · bid / ask").frame(maxWidth: .infinity)
            Text("STRIKE").frame(width: 76)
            Text("PUTS · bid / ask").frame(maxWidth: .infinity)
        }
        .font(.caption2.weight(.bold))
        .foregroundStyle(.secondary)
    }
}

struct ChainRowView: View {
    @Environment(AppModel.self) private var model
    let row: OptionChainRow
    let spot: Decimal?
    let onSelect: (Instrument) -> Void

    var body: some View {
        let callITM = spot.map { row.strike < $0 } ?? false
        let putITM = spot.map { row.strike > $0 } ?? false
        HStack(spacing: 6) {
            cell(row.call, itm: callITM)
            Text(Format.strike(row.strike))
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .frame(width: 76)
            cell(row.put, itm: putITM)
        }
    }

    private func cell(_ instrument: Instrument, itm: Bool) -> some View {
        let quote = model.quote(for: instrument)
        return Button { onSelect(instrument) } label: {
            VStack(spacing: 1) {
                Text(quote.map { Format.price($0.last, tick: instrument.tickSize) } ?? "—")
                    .font(.subheadline.monospacedDigit().weight(.medium))
                Text(quote.map { "\(Format.price($0.bid, tick: instrument.tickSize)) / \(Format.price($0.ask, tick: instrument.tickSize))" } ?? "")
                    .font(.caption2.monospacedDigit()).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .background(itm ? Color.yellow.opacity(0.12) : Color.clear, in: RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.borderless)
        .accessibilityIdentifier("chain.\(instrument.right == .call ? "call" : "put").\(Format.strike(row.strike))")
        .accessibilityLabel("\(instrument.displayName), last \(quote.map { Format.price($0.last) } ?? "unknown")")
    }
}
