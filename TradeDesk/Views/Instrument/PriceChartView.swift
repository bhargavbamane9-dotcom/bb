import Charts
import SwiftUI
import TradingCore

struct PriceChartView: View {
    let points: [PricePoint]
    let instrument: Instrument
    let source: PriceSource?

    var body: some View {
        let prices = points.map(\.price)
        let low = prices.min() ?? 0
        let high = prices.max() ?? 1
        let pad = max((high - low) * 0.1, high * 0.0005)
        let up = (points.last?.price ?? 0) >= (points.first?.price ?? 0)
        let color: Color = up ? .green : .red

        VStack(alignment: .leading, spacing: 4) {
            if points.count < 2 {
                ContentUnavailableView("Waiting for prices", systemImage: "chart.xyaxis.line")
                    .frame(height: 220)
            } else {
                Chart(points) { p in
                    AreaMark(x: .value("Time", p.time), yStart: .value("Low", low - pad), yEnd: .value("Price", p.price))
                        .foregroundStyle(LinearGradient(colors: [color.opacity(0.25), color.opacity(0.02)], startPoint: .top, endPoint: .bottom))
                    LineMark(x: .value("Time", p.time), y: .value("Price", p.price))
                        .foregroundStyle(color)
                        .lineStyle(StrokeStyle(lineWidth: 1.6))
                }
                .chartYScale(domain: (low - pad)...(high + pad))
                .chartXAxis {
                    AxisMarks(values: .automatic(desiredCount: 4)) { _ in
                        AxisGridLine()
                        AxisValueLabel(format: .dateTime.hour().minute())
                    }
                }
                .frame(height: 220)
                .accessibilityIdentifier("priceChart")
            }
            if let source {
                Text(source == .simulated
                     ? "Simulated price path (random, not a forecast). Times shown in your time zone."
                     : "Built from \(source.label.lowercased()) quotes received while this screen is open.")
                    .font(.caption2).foregroundStyle(.secondary)
            }
        }
    }
}
