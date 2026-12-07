// Alpaca adapter, written from https://docs.alpaca.markets/reference
//  - Trading API: https://paper-api.alpaca.markets (paper) or https://api.alpaca.markets (live)
//    headers APCA-API-KEY-ID / APCA-API-SECRET-KEY
//  - POST /v2/orders {symbol, qty, side, type, time_in_force, limit_price, client_order_id}
//    client_order_id must be unique per account (≤128 chars); GET /v2/orders:by_client_order_id?client_order_id=…
//  - GET /v2/account (options_trading_level: 0 none, 1 covered calls/cash-secured puts, 2 buy calls/puts, 3 spreads)
//  - GET /v2/options/contracts?underlying_symbols=…  (contract size, style, strike, expiration_date)
//  - Market data: https://data.alpaca.markets  /v2/stocks/snapshots?feed=iex|sip|delayed_sip,
//    /v1beta1/options/snapshots?feed=indicative|opra
//  - Alpaca does not offer futures.
import { BrokerError, request, monthLabel, zonedISO } from '../util.mjs';

const EXCHANGE_MAP = { NASDAQ: 'NASDAQ', NYSE: 'NYSE', ARCA: 'NYSEARCA', NYSEARCA: 'NYSEARCA', BATS: 'CBOE', AMEX: 'NYSE' };
const PENNY_ALL_PRICES = new Set(['SPY', 'QQQ', 'IWM']);
const ETF_NAME = /\b(ETF|ETN|iShares|SPDR|Vanguard .* Index|Trust Series|Select Sector)\b/i;
const isoDay = (d = new Date()) => d.toISOString().slice(0, 10);
const addDays = (day, n) => isoDay(new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000));
const weekday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();

export function mapAlpacaStatus(o) {
  const s = o.status;
  const state = {
    filled: 'filled', partially_filled: 'partiallyFilled', canceled: 'cancelled', expired: 'expired', rejected: 'rejected',
    replaced: 'cancelled', new: 'open', done_for_day: 'open', pending_cancel: 'open', pending_replace: 'open',
    stopped: 'open', suspended: 'open', calculated: 'open', held: 'accepted',
    accepted: 'accepted', pending_new: 'accepted', accepted_for_bidding: 'accepted',
  }[s] || 'unknown';
  return {
    brokerOrderID: o.id, clientOrderID: o.client_order_id, state,
    filledQuantity: Math.round(Number(o.filled_qty || 0)),
    averagePrice: o.filled_avg_price != null ? Number(o.filled_avg_price) : undefined,
    message: s, updatedAt: o.updated_at || o.submitted_at || new Date().toISOString(),
  };
}

/** Third-Friday monthly, or the Thursday before it when that Friday is a market holiday. */
export function isMonthlyExpiry(day, allExpiries) {
  const d = Number(day.slice(8, 10));
  const wd = weekday(day);
  if (wd === 5) return d >= 15 && d <= 21;
  if (wd === 4 && d >= 14 && d <= 20) return !allExpiries.includes(addDays(day, 1));
  return false;
}

export class AlpacaAdapter {
  constructor({ keyId, secretKey, env = 'paper', stockFeed = 'iex', optionsFeed = 'indicative', fetchImpl = fetch, now = () => new Date() }) {
    this.now = now;
    this.id = 'alpaca';
    this.market = 'US';
    this.keyId = keyId;
    this.secretKey = secretKey;
    this.env = env === 'live' ? 'live' : 'paper';
    this.tradingBase = this.env === 'live' ? 'https://api.alpaca.markets' : 'https://paper-api.alpaca.markets';
    this.dataBase = 'https://data.alpaca.markets';
    this.stockFeed = stockFeed;
    this.optionsFeed = optionsFeed;
    this.fetch = fetchImpl;
    this.assetCache = null;
  }

  /** Today's date in New York (YYYY-MM-DD). */
  today() {
    return this.now().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  }

  async call(method, path, { query, json, base = this.tradingBase, context = 'other' } = {}) {
    const url = new URL(base + path);
    if (query) for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v));
    const headers = { 'APCA-API-KEY-ID': this.keyId, 'APCA-API-SECRET-KEY': this.secretKey, Accept: 'application/json' };
    let body;
    if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    const res = await request(this.fetch, url, { method, headers, body });
    if (res.status === 204) return null;
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* handled below */ }
    if (res.ok) {
      if (data === null && text) throw new BrokerError('unknown', `Unreadable Alpaca response (HTTP ${res.status})`, 502);
      return data;
    }
    const message = data?.message || text || `HTTP ${res.status}`;
    if (res.status === 401) throw new BrokerError('session', `Alpaca rejected the API keys: ${message}`, 401);
    if (res.status === 404) throw new BrokerError('not_found', message, 404);
    if (res.status === 422 && /client_order_id must be unique/i.test(message)) throw new BrokerError('duplicate', message, 409);
    // On order endpoints 403 means "insufficient buying power / shares" and 422 means invalid input: definite rejections.
    if (res.status === 403) throw new BrokerError(context === 'order' ? 'rejected' : 'permission', message, context === 'order' ? 422 : 403);
    if (res.status === 422 || res.status === 400) throw new BrokerError('rejected', message, 422);
    if (res.status === 429) throw new BrokerError('rejected', `Alpaca rate limit hit, nothing was placed. Try again in a moment. (${message})`, 422);
    throw new BrokerError('unknown', message, 502);
  }

  // ---------- Capabilities ----------
  async account() {
    const [acct, positions] = await Promise.all([this.call('GET', '/v2/account'), this.call('GET', '/v2/positions')]);
    return {
      currency: 'USD', cash: Number(acct.cash), buyingPower: Number(acct.buying_power), equity: Number(acct.equity),
      positions: positions.map((p) => ({
        symbol: p.symbol, exchange: p.asset_class === 'us_option' ? 'OPRA' : (EXCHANGE_MAP[p.exchange] || p.exchange),
        quantity: Number(p.qty), averagePrice: Number(p.avg_entry_price),
        lastPrice: p.current_price != null ? Number(p.current_price) : undefined,
        unrealizedPnL: p.unrealized_pl != null ? Number(p.unrealized_pl) : undefined,
      })),
      asOf: new Date().toISOString(),
    };
  }

  async capabilities() {
    const acct = await this.call('GET', '/v2/account');
    const level = Number(acct.options_trading_level ?? acct.options_approved_level ?? 0);
    const blocked = acct.trading_blocked || acct.account_blocked || acct.status !== 'ACTIVE';
    const optionsEnabled = !blocked && level >= 2;
    const kinds = blocked ? [] : ['stock', 'etf', ...(optionsEnabled ? ['option'] : [])];
    const exchanges = blocked ? [] : ['NASDAQ', 'NYSE', 'NYSEARCA', 'CBOE', ...(optionsEnabled ? ['OPRA'] : [])];
    const stock = {
      iex: ['live', 'Real-time from IEX only (a small share of US volume) — bid/ask can differ from the national best'],
      sip: ['live', 'Real-time from all US exchanges (SIP)'],
      delayed_sip: ['delayed', '15-minute delayed, all US exchanges'],
    }[this.stockFeed] || ['delayed', this.stockFeed];
    const option = {
      indicative: ['delayed', 'Indicative feed: delayed, derived from OPRA'],
      opra: ['live', 'Real-time OPRA'],
    }[this.optionsFeed] || ['delayed', this.optionsFeed];
    const marketData = { stock: stock[0], etf: stock[0] };
    const marketDataDetail = { stock: stock[1], etf: stock[1] };
    if (optionsEnabled) { marketData.option = option[0]; marketDataDetail.option = option[1]; }
    const notes = [
      this.env === 'paper' ? 'Alpaca PAPER environment: real broker plumbing, fake money.' : 'Alpaca LIVE environment: real money.',
      'Alpaca does not offer futures. US futures stay available in TradeDesk paper trading only.',
    ];
    if (blocked) notes.push(`Trading is blocked on this account (status ${acct.status}).`);
    if (level === 1) notes.push('Options level 1 only allows covered calls and cash-secured puts; buying options needs level 2. Options are disabled here.');
    if (level === 0) notes.push('Options trading is not enabled on this Alpaca account.');
    if (optionsEnabled) notes.push(`Options level ${level}. Alpaca never allows uncovered (naked) short options.`);
    return {
      broker: 'alpaca', market: 'US', environment: this.env, accountLabel: acct.account_number,
      exchanges, instrumentKinds: kinds, orderTypes: blocked ? [] : ['market', 'limit'],
      marketData, marketDataDetail, notes,
    };
  }

  // ---------- Instruments ----------
  async assets() {
    const today = this.today();
    if (this.assetCache?.day === today) return this.assetCache.rows;
    const rows = await this.call('GET', '/v2/assets', { query: { status: 'active', asset_class: 'us_equity' } });
    const filtered = rows.filter((a) => a.tradable && EXCHANGE_MAP[a.exchange]);
    this.assetCache = { day: today, rows: filtered, bySymbol: new Map(filtered.map((a) => [a.symbol, a])) };
    return filtered;
  }

  stockInstrument(a) {
    const exchange = EXCHANGE_MAP[a.exchange];
    return {
      id: `${exchange}:${a.symbol}`, symbol: a.symbol, name: a.name || a.symbol, market: 'US', exchange,
      kind: ETF_NAME.test(a.name || '') ? 'etf' : 'stock', schedule: 'usEquity', tickSize: 0.01, lotSize: 1, multiplier: 1,
    };
  }

  async underlyingID(symbol) {
    try {
      await this.assets();
      const a = this.assetCache.bySymbol.get(symbol);
      if (a) return `${EXCHANGE_MAP[a.exchange]}:${symbol}`;
    } catch { /* fall through */ }
    return `NASDAQ:${symbol}`;
  }

  optionInstrument(c, underlyingID, allExpiries = []) {
    const strike = Number(c.strike_price);
    const [y, m] = c.expiration_date.split('-').map(Number);
    const right = c.type === 'call' ? 'call' : 'put';
    const root = c.underlying_symbol || c.root_symbol;
    const pennyAll = PENNY_ALL_PRICES.has(root);
    return {
      id: `OPRA:${c.symbol}`, symbol: c.symbol, name: `${root} ${c.expiration_date} ${strike} ${right === 'call' ? 'Call' : 'Put'}`,
      market: 'US', exchange: 'OPRA', kind: 'option', schedule: 'usEquity',
      tickSize: pennyAll ? 0.01 : 0.05, ...(pennyAll ? {} : { tickSizeBelow3: 0.01 }),
      lotSize: 1, multiplier: Number(c.size || 100), multiplierUnit: 'shares',
      underlyingID, underlyingSymbol: root, productCode: root,
      expiry: zonedISO(c.expiration_date, 16, 0, 'America/New_York'), contractMonth: monthLabel(y, m),
      strike, right, exerciseStyle: c.style === 'european' ? 'european' : 'american',
      settlement: 'physical', isMonthlyExpiry: isMonthlyExpiry(c.expiration_date, allExpiries),
    };
  }

  async search(q) {
    const query = q.trim().toUpperCase();
    if (!query) return [];
    if (/^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(query)) {
      try {
        const c = await this.call('GET', `/v2/options/contracts/${query}`);
        return [this.optionInstrument(c, await this.underlyingID(c.underlying_symbol))];
      } catch (err) { if (err.kind !== 'not_found') throw err; return []; }
    }
    const tokens = query.split(/\s+/);
    const scored = [];
    for (const a of await this.assets()) {
      const hay = `${a.symbol} ${(a.name || '').toUpperCase()}`;
      if (!tokens.every((t) => hay.includes(t))) continue;
      const rank = a.symbol === tokens[0] ? 0 : a.symbol.startsWith(tokens[0]) ? 1 : 2;
      scored.push([rank, a.symbol.length, a]);
    }
    scored.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2].symbol.localeCompare(y[2].symbol));
    return scored.slice(0, 50).map(([, , a]) => this.stockInstrument(a));
  }

  async futures() {
    return [];
  }

  async spot(symbol) {
    try {
      const snaps = await this.call('GET', '/v2/stocks/snapshots', { base: this.dataBase, query: { symbols: symbol, feed: this.stockFeed } });
      const s = (snaps.snapshots || snaps)[symbol];
      return s?.latestTrade?.p ?? s?.dailyBar?.c ?? s?.prevDailyBar?.c ?? null;
    } catch { return null; }
  }

  async contracts(query, maxPages = 3) {
    const out = [];
    let pageToken;
    for (let i = 0; i < maxPages; i++) {
      const data = await this.call('GET', '/v2/options/contracts', { query: { ...query, limit: 10000, page_token: pageToken } });
      out.push(...(data.option_contracts || []));
      pageToken = data.next_page_token;
      if (!pageToken) break;
    }
    return out;
  }

  async optionChain(underlying, expiry) {
    const sym = underlying.toUpperCase();
    const today = this.today();
    const spot = await this.spot(sym);
    // Pass 1: a narrow band of calls around the spot price, just to learn the listed expiries.
    const band = spot ? { strike_price_gte: (spot * 0.97).toFixed(2), strike_price_lte: (spot * 1.03).toFixed(2) } : {};
    const probe = await this.contracts({
      underlying_symbols: sym, status: 'active', type: 'call', expiration_date_gte: today, expiration_date_lte: addDays(today, 120), ...band,
    });
    const expiries = [...new Set(probe.map((c) => c.expiration_date))].sort();
    if (!expiries.length) return { underlying: sym, expiries: [], rows: [] };
    const wantedDay = expiry ? new Date(expiry).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) : null;
    const chosen = expiries.includes(wantedDay) ? wantedDay : expiries[0];
    // Pass 2: every call and put for that expiry within ±20% of spot.
    const wide = spot ? { strike_price_gte: (spot * 0.8).toFixed(2), strike_price_lte: (spot * 1.2).toFixed(2) } : {};
    const contracts = await this.contracts({ underlying_symbols: sym, status: 'active', expiration_date: chosen, ...wide });
    const underlyingID = await this.underlyingID(sym);
    const byStrike = new Map();
    for (const c of contracts) {
      if (c.tradable === false) continue;
      const strike = Number(c.strike_price);
      const row = byStrike.get(strike) || { strike };
      row[c.type === 'call' ? 'call' : 'put'] = this.optionInstrument(c, underlyingID, expiries);
      byStrike.set(strike, row);
    }
    let rows = [...byStrike.values()].filter((r) => r.call && r.put).sort((a, b) => a.strike - b.strike);
    if (rows.length > 31) {
      const center = spot == null ? Math.floor(rows.length / 2)
        : rows.reduce((best, r, i) => (Math.abs(r.strike - spot) < Math.abs(rows[best].strike - spot) ? i : best), 0);
      rows = rows.slice(Math.max(0, center - 15), center + 16);
    }
    return {
      underlying: sym, expiries: expiries.map((e) => zonedISO(e, 16, 0, 'America/New_York')),
      expiry: zonedISO(chosen, 16, 0, 'America/New_York'), rows,
    };
  }

  async quotes(ids) {
    const stocks = [];
    const options = [];
    for (const id of ids) {
      const [exchange, symbol] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
      if (!symbol) continue;
      (exchange === 'OPRA' ? options : stocks).push([id, symbol]);
    }
    const out = [];
    const toQuote = (id, s, source, sourceDetail) => {
      if (!s) return;
      const last = s.latestTrade?.p ?? s.dailyBar?.c ?? s.prevDailyBar?.c;
      if (last == null) return;
      const bid = s.latestQuote?.bp > 0 ? s.latestQuote.bp : last;
      const ask = s.latestQuote?.ap > 0 ? s.latestQuote.ap : last;
      const ts = [s.latestTrade?.t, s.latestQuote?.t].filter(Boolean).sort().pop() || new Date().toISOString();
      out.push({
        instrumentID: id, last, bid, ask, previousClose: s.prevDailyBar?.c ?? s.dailyBar?.o ?? last,
        timestamp: new Date(ts).toISOString(), source, sourceDetail,
      });
    };
    if (stocks.length) {
      const data = await this.call('GET', '/v2/stocks/snapshots', {
        base: this.dataBase, query: { symbols: stocks.map(([, s]) => s).join(','), feed: this.stockFeed },
      });
      const snaps = data.snapshots || data;
      const [source] = this.stockFeed === 'delayed_sip' ? ['delayed'] : ['live'];
      for (const [id, sym] of stocks) toQuote(id, snaps[sym], source, this.stockFeed.toUpperCase());
    }
    if (options.length) {
      const data = await this.call('GET', '/v1beta1/options/snapshots', {
        base: this.dataBase, query: { symbols: options.map(([, s]) => s).join(','), feed: this.optionsFeed },
      });
      const source = this.optionsFeed === 'opra' ? 'live' : 'delayed';
      for (const [id, sym] of options) toQuote(id, (data.snapshots || {})[sym], source, this.optionsFeed === 'opra' ? 'OPRA' : 'Indicative');
    }
    return out;
  }

  // ---------- Orders ----------
  orderBody(payload) {
    const body = {
      symbol: payload.symbol, qty: String(payload.quantity), side: payload.side, type: payload.type,
      time_in_force: 'day', client_order_id: payload.clientOrderID,
    };
    if (payload.type === 'limit') body.limit_price = String(payload.limitPrice);
    return body;
  }

  async placeOrder(payload) {
    try {
      return mapAlpacaStatus(await this.call('POST', '/v2/orders', { json: this.orderBody(payload), context: 'order' }));
    } catch (err) {
      if (err.kind !== 'duplicate') throw err;
      const existing = await this.findOrderByClientId(payload.clientOrderID);
      if (existing) return existing;
      throw err;
    }
  }

  async findOrderByClientId(clientOrderID) {
    try {
      return mapAlpacaStatus(await this.call('GET', '/v2/orders:by_client_order_id', { query: { client_order_id: clientOrderID } }));
    } catch (err) {
      if (err.kind === 'not_found') return null;
      throw err;
    }
  }

  async cancelOrder(brokerOrderID) {
    await this.call('DELETE', `/v2/orders/${encodeURIComponent(brokerOrderID)}`, { context: 'order' });
    return mapAlpacaStatus(await this.call('GET', `/v2/orders/${encodeURIComponent(brokerOrderID)}`));
  }

  async estimate(payload) {
    const notes = ['Alpaca has no pre-trade margin preview; buying power comes from your account.'];
    let price = payload.limitPrice != null ? Number(payload.limitPrice) : null;
    const id = `${payload.exchange}:${payload.symbol}`;
    if (price == null) {
      try {
        const [q] = await this.quotes([id]);
        if (q) { price = payload.side === 'buy' ? q.ask : q.bid; notes.push('Market order: estimated at the current quote; the fill can differ.'); }
      } catch { /* no data */ }
    }
    const multiplier = payload.kind === 'option' ? 100 : 1;
    const value = price != null ? price * payload.quantity * multiplier : undefined;
    let availableFunds;
    try {
      const acct = await this.call('GET', '/v2/account');
      availableFunds = Number(payload.kind === 'option' ? acct.options_buying_power ?? acct.buying_power : acct.buying_power);
    } catch (err) { if (err.kind === 'session') throw err; }
    return { value, premium: payload.kind === 'option' ? value : undefined, availableFunds, source: 'estimate', notes };
  }
}
