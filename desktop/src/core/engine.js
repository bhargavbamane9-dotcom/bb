// Paper trading: separate INR and USD balances plus orders, executions and positions. Saved as JSON.

import { round, roundToTick, isMultipleOfTick } from './decimal.js';
import { executionPriceFor, estimatedPrice } from './fills.js';
import { futuresMargin, shortOptionMargin, intrinsic } from './pricing.js';
import { marketStatus } from './schedule.js';
import { exchangeName } from './market.js';
import {
  currencyOf, unitsPerContract, isExpired, isTradable, tickAt, quantityUnit, quantityDescription, timeZoneOf,
} from './instrument.js';
import * as Format from './format.js';

export const DEFAULT_INR = 1000000;
export const DEFAULT_USD = 100000;

export const sideSign = (side) => (side === 'buy' ? 1 : -1);

export class PaperError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

const errors = {
  duplicate: (existingOrderID) => new PaperError('duplicateClientOrderID', 'This order was already placed. It was not sent again.', { existingOrderID }),
  invalidQuantity: () => new PaperError('invalidQuantity', 'Quantity must be at least 1.'),
  invalidLimit: (reason) => new PaperError('invalidLimitPrice', reason),
  notTradable: () => new PaperError('notTradable', "This instrument can't be traded directly (indices are quoted only — trade their futures or options)."),
  expired: () => new PaperError('contractExpired', 'This contract has expired.'),
  funds: (required, available, currency) => new PaperError('insufficientFunds',
    `Insufficient funds: needs ${Format.money(required, currency)}, available ${Format.money(available, currency)}.`, { required, available }),
  holdings: (available) => new PaperError('insufficientHoldings',
    `You can sell at most ${available} shares (short selling stocks is not supported in paper trading).`, { available }),
  notFound: () => new PaperError('orderNotFound', 'Order not found.'),
  notOpen: () => new PaperError('orderNotOpen', 'Only open orders can be cancelled.'),
  noQuote: () => new PaperError('noQuote', 'No price available for this instrument.'),
};

export function freshAccountState(inr = DEFAULT_INR, usd = DEFAULT_USD) {
  return {
    INR: { currency: 'INR', startingBalance: inr, cash: inr, realizedPnL: 0 },
    USD: { currency: 'USD', startingBalance: usd, cash: usd, realizedPnL: 0 },
    orders: [], trades: [], positions: [],
  };
}

export const unrealizedPnL = (p, mark) => round((mark - p.averagePrice) * p.quantity * unitsPerContract(p.instrument), 6);
export const marketValue = (p, mark) => round(mark * p.quantity * unitsPerContract(p.instrument), 6);
export const tradeValue = (t) => round(t.price * t.quantity * unitsPerContract(t.instrument), 6);

export const REQUIREMENT_LABELS = {
  cash: 'Cash required', premiumPayable: 'Premium payable', premiumReceivable: 'Premium receivable',
  margin: 'Margin required (est.)', none: 'Funds required',
};

const defaultId = () => globalThis.crypto.randomUUID();

export class PaperTradingEngine {
  constructor(state = freshAccountState(), { practiceOutsideMarketHours = true, newId = defaultId } = {}) {
    this.state = state;
    this.practiceOutsideMarketHours = practiceOutsideMarketHours;
    this.newId = newId;
  }

  // Queries

  get openOrders() { return this.state.orders.filter((o) => o.status === 'pending'); }
  position(instrumentID) { return this.state.positions.find((p) => p.instrument.id === instrumentID) ?? null; }
  order(clientOrderID) { return this.state.orders.find((o) => o.clientOrderID === clientOrderID) ?? null; }

  reserved(currency) {
    return round(this.openOrders.filter((o) => currencyOf(o.instrument) === currency).reduce((s, o) => s + o.reservedFunds, 0), 6);
  }

  /** Margin currently blocked by open futures and short option positions. */
  blockedMargin(currency, prices) {
    return round(this.state.positions.filter((p) => currencyOf(p.instrument) === currency)
      .reduce((total, p) => total + this.marginFor(p, prices), 0), 6);
  }

  marginFor(p, prices) {
    const i = p.instrument;
    const mark = prices.quote(i)?.last ?? p.averagePrice;
    if (i.kind === 'future') return futuresMargin(i, mark, Math.abs(p.quantity));
    if (i.kind === 'option' && p.quantity < 0) {
      const underlying = prices.underlyingPrice(i) ?? i.strike ?? 0;
      return shortOptionMargin(i, mark, underlying, -p.quantity);
    }
    return 0;
  }

  available(currency, prices) {
    return round(this.state[currency].cash - this.blockedMargin(currency, prices) - this.reserved(currency), 6);
  }

  summary(currency, prices) {
    let unrealized = 0;
    let futuresUnrealized = 0;
    let value = 0;
    for (const p of this.state.positions) {
      if (currencyOf(p.instrument) !== currency) continue;
      const mark = prices.quote(p.instrument)?.last ?? p.averagePrice;
      const pnl = unrealizedPnL(p, mark);
      unrealized += pnl;
      if (p.instrument.kind === 'future') futuresUnrealized += pnl; else value += marketValue(p, mark);
    }
    const account = this.state[currency];
    const blockedMargin = this.blockedMargin(currency, prices);
    const reservedForOrders = this.reserved(currency);
    const equity = round(account.cash + value + futuresUnrealized, 6);
    return {
      currency, startingBalance: account.startingBalance, cash: account.cash, blockedMargin, reservedForOrders,
      unrealizedPnL: round(unrealized, 6), realizedPnL: account.realizedPnL, positionsValue: round(value, 6),
      futuresUnrealized: round(futuresUnrealized, 6),
      available: round(account.cash - blockedMargin - reservedForOrders, 6),
      equity, totalPnL: round(equity - account.startingBalance, 6),
    };
  }

  // Pre-trade

  /** Splits an order into the part that closes an existing position and the part that opens new exposure. */
  split(request) {
    const held = this.position(request.instrument.id)?.quantity ?? 0;
    const delta = sideSign(request.side) * request.quantity;
    const closing = held !== 0 && (held > 0) !== (delta > 0) ? Math.min(Math.abs(held), request.quantity) : 0;
    return { closing, opening: request.quantity - closing };
  }

  /** Shares of a stock that can still be sold (held minus shares already committed to open sell orders). */
  sellableQuantity(instrumentID) {
    const held = Math.max(0, this.position(instrumentID)?.quantity ?? 0);
    const pending = this.openOrders.filter((o) => o.instrument.id === instrumentID && o.side === 'sell').reduce((s, o) => s + o.quantity, 0);
    return Math.max(0, held - pending);
  }

  preview(request, quote, prices, now) {
    const i = request.instrument;
    const qty = Math.max(request.quantity, 0);
    const priceEst = estimatedPrice(request.side, request.type, request.limitPrice, quote);
    const value = round(priceEst * qty * unitsPerContract(i), 2);
    const { closing, opening } = this.split(request);
    const warnings = [];
    let blocking = null;
    let premium = null;
    let margin = null;
    let requirement = 'none';
    let required = 0;

    switch (i.kind) {
      case 'stock': case 'etf':
        requirement = 'cash';
        if (request.side === 'buy') required = value;
        break;
      case 'future':
        requirement = 'margin';
        margin = futuresMargin(i, priceEst, opening);
        required = margin;
        if (closing > 0) warnings.push(`${closing} ${quantityUnit(i, closing)} will close part of your existing position.`);
        break;
      case 'option':
        premium = value;
        if (request.side === 'buy') {
          requirement = 'premiumPayable';
          required = value;
        } else {
          requirement = opening > 0 ? 'margin' : 'premiumReceivable';
          if (opening > 0) {
            const underlying = prices.underlyingPrice(i) ?? i.strike ?? 0;
            margin = shortOptionMargin(i, priceEst, underlying, opening);
            required = margin;
            warnings.push("Selling options you don't own (writing) has large or unlimited risk.");
          }
        }
        break;
      default:
        break;
    }

    const currency = currencyOf(i);
    const available = this.available(currency, prices);
    const invalid = this.validationError(request, quote, now);
    if (invalid) blocking = invalid.message;
    else if (required > available) blocking = errors.funds(required, available, currency).message;

    if (!marketStatus(i.schedule, now).isOpen) {
      warnings.push(this.practiceOutsideMarketHours
        ? `${exchangeName(i.exchange)} is closed. Practice mode keeps simulated prices moving, so this paper order can still fill.`
        : `${exchangeName(i.exchange)} is closed. The order will wait until the market opens.`);
    }
    if (request.type === 'limit' && request.limitPrice > 0 && quote.last > 0) {
      const distance = Math.abs((request.limitPrice - quote.last) / quote.last);
      if (distance > 0.05) warnings.push(`Limit is ${(distance * 100).toFixed(1)}% away from the last price.`);
    }
    if (i.expiry !== undefined && i.expiry - now < 2 * 24 * 3600 * 1000) {
      warnings.push(`This contract expires soon (${Format.weekdayDay(i.expiry, timeZoneOf(i))}).`);
    }

    return {
      request, estimatedPrice: priceEst, units: qty * i.lotSize, estimatedValue: value, premium, margin, requirement,
      requiredFunds: required, availableFunds: available, closingQuantity: closing, openingQuantity: opening,
      warnings, blockingReason: blocking, canSubmit: blocking === null, currency,
    };
  }

  validationError(request, quote, now) {
    const i = request.instrument;
    const existing = this.order(request.clientOrderID);
    if (existing) return errors.duplicate(existing.id);
    if (!isTradable(i)) return errors.notTradable();
    if (!Number.isInteger(request.quantity) || request.quantity < 1) return errors.invalidQuantity();
    if (isExpired(i, now)) return errors.expired();
    if (request.type === 'limit') {
      const limit = request.limitPrice;
      if (!(limit > 0)) return errors.invalidLimit('Enter a limit price above zero.');
      const tick = tickAt(i, limit);
      if (!isMultipleOfTick(limit, tick)) {
        return errors.invalidLimit(`Limit price must be a multiple of the tick size ${Format.price(tick, tick)}.`);
      }
    }
    if ((i.kind === 'stock' || i.kind === 'etf') && request.side === 'sell') {
      const sellable = this.sellableQuantity(i.id);
      if (request.quantity > sellable) return errors.holdings(sellable);
    }
    if (!quote || (!(quote.bid > 0) && !(quote.ask > 0))) return errors.noQuote();
    return null;
  }

  // Orders

  /** Places a paper order. The same clientOrderID can only ever create one order. */
  submit(request, quote, prices, now) {
    const invalid = this.validationError(request, quote, now);
    if (invalid) throw invalid;
    const preview = this.preview(request, quote, prices, now);
    const currency = currencyOf(request.instrument);
    if (preview.requiredFunds > preview.availableFunds) throw errors.funds(preview.requiredFunds, preview.availableFunds, currency);
    const order = {
      id: this.newId(), clientOrderID: request.clientOrderID, instrument: request.instrument, side: request.side,
      type: request.type, quantity: request.quantity, limitPrice: request.type === 'limit' ? request.limitPrice : null,
      status: 'pending', createdAt: now, updatedAt: now, fillPrice: null, filledAt: null,
      reservedFunds: preview.requiredFunds, statusMessage: null,
    };
    this.state.orders.push(order);
    if (this.canTrade(order.instrument, now)) {
      this.tryFill(order, quote, prices, now);
    } else {
      order.statusMessage = `Waiting for ${exchangeName(order.instrument.exchange)} to open`;
    }
    return order;
  }

  cancel(orderID, now) {
    const order = this.state.orders.find((o) => o.id === orderID);
    if (!order) throw errors.notFound();
    if (order.status !== 'pending') throw errors.notOpen();
    Object.assign(order, { status: 'cancelled', reservedFunds: 0, updatedAt: now, statusMessage: 'Cancelled by you' });
    return order;
  }

  /** Checks every open order against fresh quotes. Returns the executions that happened. */
  process(prices, now) {
    const trades = [];
    for (const order of this.state.orders) {
      if (order.status !== 'pending') continue;
      if (isExpired(order.instrument, now)) {
        Object.assign(order, { status: 'expired', reservedFunds: 0, updatedAt: now, statusMessage: 'Contract expired before the order filled' });
        continue;
      }
      if (!this.canTrade(order.instrument, now)) continue;
      const quote = prices.quote(order.instrument);
      if (!quote) continue;
      const trade = this.tryFill(order, quote, prices, now);
      if (trade) trades.push(trade);
    }
    return trades;
  }

  canTrade(i, now) {
    return this.practiceOutsideMarketHours || marketStatus(i.schedule, now).isOpen;
  }

  tryFill(order, quote, prices, now) {
    if (order.status !== 'pending') return null;
    const fillPrice = executionPriceFor(order, quote);
    if (fillPrice === null) return null;

    // Re-check funds at the actual execution price, after releasing this order's own reservation.
    order.reservedFunds = 0;
    const needed = this.requiredFunds(order, fillPrice, prices);
    const currency = currencyOf(order.instrument);
    const available = this.available(currency, prices);
    if (needed > available) {
      Object.assign(order, { status: 'rejected', updatedAt: now, statusMessage: errors.funds(needed, available, currency).message });
      return null;
    }
    const trade = this.applyExecution(order.instrument, order.side, order.quantity, fillPrice, order.id, now, false);
    Object.assign(order, { status: 'filled', fillPrice, filledAt: now, updatedAt: now, statusMessage: null });
    return trade;
  }

  requiredFunds(request, fillPrice, prices) {
    const i = request.instrument;
    const { opening } = this.split(request);
    const value = fillPrice * request.quantity * unitsPerContract(i);
    switch (i.kind) {
      case 'stock': case 'etf': return request.side === 'buy' ? round(value, 6) : 0;
      case 'future': return futuresMargin(i, fillPrice, opening);
      case 'option': {
        if (request.side === 'buy') return round(value, 6);
        if (opening <= 0) return 0;
        const underlying = prices.underlyingPrice(i) ?? i.strike ?? 0;
        // Premium received on the sale offsets part of the margin.
        const credit = fillPrice * opening * unitsPerContract(i);
        return Math.max(0, round(shortOptionMargin(i, fillPrice, underlying, opening) - credit, 6));
      }
      default: return 0;
    }
  }

  /**
   * Updates position, cash and realised P&L for one execution.
   * Stocks and options settle the full price in cash. Futures only move cash by realised P&L (margin is blocked,
   * not spent). P&L always uses price × quantity × lot size × multiplier.
   */
  applyExecution(i, side, quantity, fillPrice, orderID, now, isSettlement) {
    const units = unitsPerContract(i);
    const index = this.state.positions.findIndex((p) => p.instrument.id === i.id);
    const position = index >= 0
      ? { ...this.state.positions[index] }
      : { instrument: i, quantity: 0, averagePrice: 0, realizedPnL: 0, openedAt: now, updatedAt: now };
    const held = position.quantity;
    const delta = sideSign(side) * quantity;
    const closing = held !== 0 && (held > 0) !== (delta > 0) ? Math.min(Math.abs(held), quantity) : 0;
    const opening = quantity - closing;
    const direction = held > 0 ? 1 : -1;
    const realized = closing > 0 ? round(closing * (fillPrice - position.averagePrice) * direction * units, 2) : 0;

    const newQuantity = held + delta;
    if (closing === 0) {
      const totalCost = Math.abs(held) * position.averagePrice + quantity * fillPrice;
      position.averagePrice = round(totalCost / (Math.abs(held) + quantity), 6);
      if (held === 0) position.openedAt = now;
    } else if (opening > 0) {
      position.averagePrice = fillPrice;
      position.openedAt = now;
    }
    position.quantity = newQuantity;
    position.realizedPnL = round(position.realizedPnL + realized, 6);
    position.updatedAt = now;

    if (index >= 0) {
      if (newQuantity === 0) this.state.positions.splice(index, 1); else this.state.positions[index] = position;
    } else if (newQuantity !== 0) {
      this.state.positions.push(position);
    }

    const account = this.state[currencyOf(i)];
    account.realizedPnL = round(account.realizedPnL + realized, 6);
    if (i.kind === 'future') account.cash = round(account.cash + realized, 6);
    else account.cash = round(account.cash - sideSign(side) * quantity * fillPrice * units, 6);

    const trade = {
      id: this.newId(), orderID, instrument: i, side, quantity, price: fillPrice, timestamp: now,
      realizedPnL: realized, isExpirySettlement: isSettlement,
    };
    this.state.trades.push(trade);
    return trade;
  }

  /**
   * Closes positions in expired contracts. Options settle at intrinsic value against the underlying; futures at the
   * underlying price. (Paper trading cash-settles everything, including physically settled contracts.)
   */
  settleExpired(prices, now) {
    const trades = [];
    for (const order of this.state.orders) {
      if (order.status === 'pending' && isExpired(order.instrument, now)) {
        Object.assign(order, { status: 'expired', reservedFunds: 0, updatedAt: now, statusMessage: 'Contract expired before the order filled' });
      }
    }
    for (const position of [...this.state.positions]) {
      const i = position.instrument;
      if (!isExpired(i, now)) continue;
      const underlying = prices.underlyingPrice(i);
      if (underlying === null || underlying === undefined) continue;
      let settlement;
      if (i.kind === 'option') settlement = roundToTick(intrinsic(i.right ?? 'call', underlying, i.strike ?? 0), tickAt(i, underlying));
      else if (i.kind === 'future') settlement = roundToTick(underlying, i.tickSize);
      else continue;
      const side = position.quantity > 0 ? 'sell' : 'buy';
      trades.push(this.applyExecution(i, side, Math.abs(position.quantity), settlement, null, now, true));
    }
    return trades;
  }

  reset(inr = DEFAULT_INR, usd = DEFAULT_USD) {
    this.state = freshAccountState(inr, usd);
  }
}

export function fillDescription(order) {
  const i = order.instrument;
  return `${order.side.toUpperCase()} ${quantityDescription(i, order.quantity)}`;
}
