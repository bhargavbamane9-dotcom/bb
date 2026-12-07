// When and at what price a paper order executes.
//
// - Market buy fills at the ask; market sell fills at the bid.
// - Buy limit fills only when ask ≤ limit, at the ask: never above the limit.
// - Sell limit fills only when bid ≥ limit, at the bid: never below the limit.

export function executionPrice(side, type, limitPrice, bid, ask) {
  if (type === 'market') {
    if (side === 'buy') return ask > 0 ? ask : null;
    return bid > 0 ? bid : null;
  }
  if (!(limitPrice > 0)) return null;
  if (side === 'buy') return ask > 0 && ask <= limitPrice ? ask : null;
  return bid > 0 && bid >= limitPrice ? bid : null;
}

export function executionPriceFor(order, quote) {
  return executionPrice(order.side, order.type, order.limitPrice, quote.bid, quote.ask);
}

/** Price used to estimate cost before the order fills. */
export function estimatedPrice(side, type, limitPrice, quote) {
  if (type === 'limit' && limitPrice > 0) {
    // A marketable limit fills at the better market price; otherwise assume the limit.
    return executionPrice(side, 'limit', limitPrice, quote.bid, quote.ask) ?? limitPrice;
  }
  return side === 'buy' ? quote.ask : quote.bid;
}
