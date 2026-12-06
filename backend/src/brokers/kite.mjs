// Zerodha Kite Connect v3 adapter, written from https://kite.trade/docs/connect/v3/
//  - Auth header:  Authorization: token api_key:access_token, X-Kite-Version: 3
//  - Login: https://kite.zerodha.com/connect/login?v=3&api_key=… → request_token →
//           POST /session/token (api_key, request_token, checksum = SHA-256(api_key + request_token + api_secret))
//  - Access tokens expire at 06:00 IST the next day.
//  - Orders: POST /orders/regular (form), GET /orders, DELETE /orders/regular/:order_id. `tag` ≤ 20 alphanumerics.
//  - Quotes: GET /quote?i=EXCHANGE:TRADINGSYMBOL (≤500, 1 req/s). Instruments: GET /instruments (CSV).
//  - Margins: POST /margins/orders (JSON). Funds: GET /user/margins. Positions: GET /portfolio/positions.
import { BrokerError, request, sha256Hex, parseCsvLine, monthLabel, zonedISO, nextKiteExpiry, JsonFile } from '../util.mjs';

const API = 'https://api.kite.trade';
const SUPPORTED_EXCHANGES = ['NSE', 'BSE', 'NFO', 'BFO'];
// The app's sample catalog uses short index IDs; Kite quotes indices by their full trading symbol.
const INDEX_ALIASES = { 'NSE:NIFTY': 'NSE:NIFTY 50', 'NSE:BANKNIFTY': 'NSE:NIFTY BANK' };
// F&O "name" in the instruments dump → the index's Kite quote key.
const INDEX_UNDERLYINGS = {
  NIFTY: 'NSE:NIFTY 50', BANKNIFTY: 'NSE:NIFTY BANK', FINNIFTY: 'NSE:NIFTY FIN SERVICE', MIDCPNIFTY: 'NSE:NIFTY MID SELECT',
  SENSEX: 'BSE:SENSEX', BANKEX: 'BSE:BANKEX',
};
const INDEX_SYMBOL_TO_FNO = Object.fromEntries(Object.entries(INDEX_UNDERLYINGS).map(([name, key]) => [key.split(':')[1], name]));
/** "NIFTY 50" (index symbol) or "NIFTY" → the F&O product name used in the instruments dump. */
export const fnoName = (symbol) => INDEX_SYMBOL_TO_FNO[symbol.toUpperCase()] || symbol.toUpperCase();

const istTimestampToISO = (s) => (s ? new Date(`${s.replace(' ', 'T')}+05:30`).toISOString() : new Date().toISOString());

export function kiteChecksum(apiKey, requestToken, apiSecret) {
  return sha256Hex(apiKey + requestToken + apiSecret);
}

export function mapKiteStatus(order) {
  const s = (order.status || '').toUpperCase();
  let state = 'accepted';
  if (s === 'COMPLETE') state = 'filled';
  else if (s === 'REJECTED') state = 'rejected';
  else if (s === 'CANCELLED') state = 'cancelled';
  else if (s === 'OPEN' || s === 'TRIGGER PENDING') state = order.filled_quantity > 0 ? 'partiallyFilled' : 'open';
  return {
    brokerOrderID: String(order.order_id),
    clientOrderID: order.tag || (order.tags || [])[0] || '',
    state,
    filledQuantity: Number(order.filled_quantity || 0),
    averagePrice: order.average_price ? Number(order.average_price) : undefined,
    message: order.status_message || order.status || undefined,
    updatedAt: istTimestampToISO(order.exchange_update_timestamp || order.order_timestamp),
  };
}

export class KiteAdapter {
  constructor({ apiKey, apiSecret, productEquity = 'CNC', productFno = 'NRML', marketProtection = '-1', fetchImpl = fetch, sessionFile, now = () => new Date() }) {
    this.now = now;
    this.id = 'zerodha';
    this.market = 'IN';
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.productEquity = productEquity;
    this.productFno = productFno;
    this.marketProtection = marketProtection;
    this.fetch = fetchImpl;
    this.session = new JsonFile(sessionFile, {});
    this.instrumentCache = null;
  }

  /** Today's date in India (YYYY-MM-DD). Contracts expiring today stay listed until the day ends. */
  today() {
    return this.now().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  }

  loginURL() {
    return `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(this.apiKey)}`;
  }

  get accessToken() {
    const s = this.session.value;
    if (!s.accessToken || !s.expiresAt || new Date(s.expiresAt) <= new Date()) return null;
    return s.accessToken;
  }

  async exchangeRequestToken(requestToken) {
    const body = new URLSearchParams({ api_key: this.apiKey, request_token: requestToken, checksum: kiteChecksum(this.apiKey, requestToken, this.apiSecret) });
    const data = await this.call('POST', '/session/token', { body, auth: false });
    this.session.value = { accessToken: data.access_token, userId: data.user_id, expiresAt: nextKiteExpiry() };
    this.session.save();
    return data;
  }

  async call(method, path, { query, body, json, auth = true } = {}) {
    if (auth && !this.accessToken) throw new BrokerError('session', 'Kite session missing or expired. Open "Log in to Kite" in the app (needed once a day).', 401);
    const url = new URL(API + path);
    if (query) for (const [k, v] of query) url.searchParams.append(k, v);
    const headers = { 'X-Kite-Version': '3' };
    if (auth) headers.Authorization = `token ${this.apiKey}:${this.accessToken}`;
    let payload;
    if (body) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = body.toString(); }
    if (json) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(json); }
    const res = await request(this.fetch, url, { method, headers, body: payload });
    const text = await res.text();
    if (path === '/instruments') {
      if (!res.ok) throw new BrokerError('unknown', `Kite instruments failed: HTTP ${res.status}`, res.status);
      return text;
    }
    let data;
    try { data = JSON.parse(text); } catch { throw new BrokerError('unknown', `Unreadable Kite response (HTTP ${res.status})`, res.status); }
    if (res.ok && data.status !== 'error') return data.data;
    const type = data.error_type || '';
    const message = data.message || `HTTP ${res.status}`;
    if (type === 'TokenException' || res.status === 403 && /token|session/i.test(message)) throw new BrokerError('session', message, 401);
    if (type === 'PermissionException') throw new BrokerError('permission', message, 403);
    if (['InputException', 'OrderException', 'MarginException', 'HoldingException', 'UserException'].includes(type) || res.status === 400) {
      throw new BrokerError('rejected', message, 422);
    }
    if (res.status === 404) throw new BrokerError('not_found', message, 404);
    // NetworkException, DataException, GeneralException, 5xx: the order may or may not have reached the exchange.
    throw new BrokerError('unknown', message, 502);
  }

  // ---------- Capabilities ----------
  async capabilities() {
    const profile = await this.call('GET', '/user/profile');
    const exchanges = (profile.exchanges || []).filter((e) => SUPPORTED_EXCHANGES.includes(e));
    const kinds = new Set();
    if (exchanges.some((e) => e === 'NSE' || e === 'BSE')) { kinds.add('stock'); kinds.add('index'); }
    if (exchanges.some((e) => e === 'NFO' || e === 'BFO')) { kinds.add('future'); kinds.add('option'); }
    const orderTypes = (profile.order_types || []).map((t) => ({ MARKET: 'market', LIMIT: 'limit' })[t]).filter(Boolean);
    let data = null;
    try {
      await this.call('GET', '/quote/ltp', { query: [['i', 'NSE:INFY']] });
      data = 'live';
    } catch (err) {
      if (err.kind === 'session') throw err;
    }
    const marketData = {};
    const marketDataDetail = {};
    for (const k of kinds) {
      if (data) marketData[k] = data;
      else marketDataDetail[k] = 'Quote API not enabled — needs a Kite Connect plan with market data';
    }
    const unsupported = (profile.exchanges || []).filter((e) => !SUPPORTED_EXCHANGES.includes(e));
    const notes = [
      'SEBI rules: Kite order APIs must be called from the static IP registered in your Kite developer console.',
      `Products: stocks use ${this.productEquity}, F&O uses ${this.productFno}.`,
    ];
    if (unsupported.length) notes.push(`Enabled on your account but not supported in this app yet: ${unsupported.join(', ')}.`);
    return {
      broker: 'zerodha', market: 'IN', environment: 'live', accountLabel: profile.user_id,
      exchanges, instrumentKinds: [...kinds], orderTypes, marketData, marketDataDetail,
      sessionExpiresAt: this.session.value.expiresAt, notes,
    };
  }

  // ---------- Instruments ----------
  async instruments() {
    const today = this.today();
    // Zerodha regenerates the dump each morning (around 08:30 IST), so refresh it at least every 6 hours.
    const fresh = this.instrumentCache && this.now() - this.instrumentCache.fetchedAt < 6 * 3600_000;
    if (this.instrumentCache?.day === today && fresh) return this.instrumentCache.rows;
    const csv = await this.call('GET', '/instruments');
    const lines = csv.split(/\r?\n/).filter(Boolean);
    const header = parseCsvLine(lines.shift());
    const idx = Object.fromEntries(header.map((h, i) => [h, i]));
    const rows = [];
    for (const line of lines) {
      const f = parseCsvLine(line);
      const exchange = f[idx.exchange];
      if (!SUPPORTED_EXCHANGES.includes(exchange)) continue;
      rows.push({
        tradingsymbol: f[idx.tradingsymbol], name: f[idx.name], expiry: f[idx.expiry], strike: Number(f[idx.strike] || 0),
        tick_size: Number(f[idx.tick_size] || 0.05), lot_size: Number(f[idx.lot_size] || 1), instrument_type: f[idx.instrument_type],
        segment: f[idx.segment], exchange,
      });
    }
    // Monthly = last listed expiry of the month for that underlying.
    const lastOfMonth = {};
    for (const r of rows) {
      if (!r.expiry) continue;
      const key = `${r.name}|${r.expiry.slice(0, 7)}`;
      if (!lastOfMonth[key] || r.expiry > lastOfMonth[key]) lastOfMonth[key] = r.expiry;
    }
    for (const r of rows) r.isMonthly = r.expiry ? lastOfMonth[`${r.name}|${r.expiry.slice(0, 7)}`] === r.expiry : undefined;
    this.instrumentCache = { day: today, rows, fetchedAt: this.now().getTime() };
    return rows;
  }

  toInstrument(r) {
    const base = {
      id: `${r.exchange}:${r.tradingsymbol}`, symbol: r.tradingsymbol, market: 'IN', exchange: r.exchange, schedule: 'nse',
      tickSize: r.tick_size || 0.05, lotSize: 1, multiplier: 1,
    };
    if (r.instrument_type === 'EQ' || !r.expiry) {
      const isIndex = r.segment === 'INDICES';
      return { ...base, name: r.name || r.tradingsymbol, kind: isIndex ? 'index' : 'stock' };
    }
    const [y, m] = r.expiry.split('-').map(Number);
    const isIndexProduct = r.name in INDEX_UNDERLYINGS;
    const common = {
      ...base, lotSize: r.lot_size, underlyingID: INDEX_UNDERLYINGS[r.name] || `NSE:${r.name}`, underlyingSymbol: r.name,
      productCode: r.name, expiry: zonedISO(r.expiry, 15, 30, 'Asia/Kolkata'), contractMonth: monthLabel(y, m),
      settlement: isIndexProduct ? 'cash' : 'physical', isMonthlyExpiry: r.isMonthly,
    };
    if (r.instrument_type === 'FUT') return { ...common, name: `${r.name} Futures ${monthLabel(y, m)}`, kind: 'future' };
    const right = r.instrument_type === 'CE' ? 'call' : 'put';
    return { ...common, name: `${r.name} ${r.strike} ${right === 'call' ? 'Call' : 'Put'}`, kind: 'option', strike: r.strike, right, exerciseStyle: 'european' };
  }

  async search(q) {
    const tokens = q.toUpperCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    const rows = await this.instruments();
    const today = this.today();
    const scored = [];
    for (const r of rows) {
      if (r.expiry && r.expiry < today) continue;
      const hay = `${r.tradingsymbol} ${r.name}`.toUpperCase();
      if (!tokens.every((t) => hay.includes(t))) continue;
      const exact = r.tradingsymbol === tokens[0] ? 0 : r.tradingsymbol.startsWith(tokens[0]) ? 1 : 2;
      scored.push([exact * 10 + (r.expiry ? 5 : 0), r.expiry || '', r]);
    }
    scored.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
    return scored.slice(0, 50).map(([, , r]) => this.toInstrument(r));
  }

  async futures(underlying) {
    underlying = fnoName(underlying);
    const rows = await this.instruments();
    const today = this.today();
    return rows.filter((r) => r.name === underlying && r.instrument_type === 'FUT' && r.expiry >= today)
      .sort((a, b) => a.expiry.localeCompare(b.expiry)).map((r) => this.toInstrument(r));
  }

  async optionChain(underlying, expiry) {
    underlying = fnoName(underlying);
    const rows = await this.instruments();
    const today = this.today();
    const options = rows.filter((r) => r.name === underlying && (r.instrument_type === 'CE' || r.instrument_type === 'PE') && r.expiry >= today);
    const expiries = [...new Set(options.map((r) => r.expiry))].sort();
    const wantedDay = expiry ? new Date(expiry).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : null;
    const wanted = expiries.includes(wantedDay) ? wantedDay : expiries[0];
    const byStrike = new Map();
    for (const r of options.filter((o) => o.expiry === wanted)) {
      const row = byStrike.get(r.strike) || { strike: r.strike };
      row[r.instrument_type === 'CE' ? 'call' : 'put'] = this.toInstrument(r);
      byStrike.set(r.strike, row);
    }
    let all = [...byStrike.values()].filter((r) => r.call && r.put).sort((a, b) => a.strike - b.strike);
    let spot = null;
    try {
      const key = INDEX_UNDERLYINGS[underlying] || `NSE:${underlying}`;
      const ltp = await this.call('GET', '/quote/ltp', { query: [['i', key]] });
      spot = ltp[key]?.last_price ?? null;
    } catch { /* no market data entitlement */ }
    const center = spot == null ? Math.floor(all.length / 2) : all.reduce((best, r, i) => (Math.abs(r.strike - spot) < Math.abs(all[best].strike - spot) ? i : best), 0);
    all = all.slice(Math.max(0, center - 15), center + 16);
    return { underlying, expiries: expiries.map((e) => zonedISO(e, 15, 30, 'Asia/Kolkata')), expiry: wanted ? zonedISO(wanted, 15, 30, 'Asia/Kolkata') : undefined, rows: all };
  }

  async quotes(ids) {
    const keys = ids.map((id) => INDEX_ALIASES[id] || id).slice(0, 500);
    const data = await this.call('GET', '/quote', { query: keys.map((k) => ['i', k]) });
    const out = [];
    ids.forEach((id, i) => {
      const q = data[keys[i]];
      if (!q) return;
      const bid = q.depth?.buy?.[0]?.price || q.last_price;
      const ask = q.depth?.sell?.[0]?.price || q.last_price;
      out.push({
        instrumentID: id, last: q.last_price, bid, ask, previousClose: q.ohlc?.close ?? q.last_price,
        timestamp: istTimestampToISO(q.last_trade_time || q.timestamp), source: 'live',
      });
    });
    return out;
  }

  // ---------- Orders ----------
  product(payload) {
    return payload.exchange === 'NFO' || payload.exchange === 'BFO' ? this.productFno : this.productEquity;
  }

  orderParams(payload) {
    const p = new URLSearchParams({
      tradingsymbol: payload.symbol, exchange: payload.exchange, transaction_type: payload.side === 'buy' ? 'BUY' : 'SELL',
      order_type: payload.type === 'limit' ? 'LIMIT' : 'MARKET', quantity: String(payload.units), product: this.product(payload),
      validity: 'DAY', tag: payload.clientOrderID,
    });
    if (payload.type === 'limit') p.set('price', String(payload.limitPrice));
    else p.set('market_protection', String(this.marketProtection));
    return p;
  }

  async placeOrder(payload) {
    const data = await this.call('POST', '/orders/regular', { body: this.orderParams(payload) });
    return (await this.findOrderByClientId(payload.clientOrderID).catch(() => null))
      || { brokerOrderID: String(data.order_id), clientOrderID: payload.clientOrderID, state: 'accepted', filledQuantity: 0 };
  }

  async findOrderByClientId(clientOrderID) {
    const orders = await this.call('GET', '/orders');
    const matches = orders.filter((o) => o.tag === clientOrderID || (o.tags || []).includes(clientOrderID));
    if (!matches.length) return null;
    return mapKiteStatus(matches[matches.length - 1]);
  }

  async cancelOrder(brokerOrderID) {
    await this.call('DELETE', `/orders/regular/${encodeURIComponent(brokerOrderID)}`);
    const history = await this.call('GET', `/orders/${encodeURIComponent(brokerOrderID)}`);
    return mapKiteStatus(history[history.length - 1]);
  }

  async estimate(payload) {
    const value = payload.limitPrice != null ? Number(payload.limitPrice) * payload.units : undefined;
    const result = { value, premium: payload.kind === 'option' ? value : undefined, source: 'estimate', notes: [] };
    try {
      const margins = await this.call('POST', '/margins/orders', {
        json: [{
          exchange: payload.exchange, tradingsymbol: payload.symbol, transaction_type: payload.side === 'buy' ? 'BUY' : 'SELL',
          variety: 'regular', product: this.product(payload), order_type: payload.type === 'limit' ? 'LIMIT' : 'MARKET',
          quantity: payload.units, price: payload.limitPrice ?? 0, trigger_price: 0,
        }],
      });
      const m = margins[0] || {};
      result.margin = m.total;
      result.charges = m.charges?.total;
      result.source = 'broker';
    } catch (err) {
      if (err.kind === 'session') throw err;
      result.notes.push(`Kite margin API unavailable: ${err.message}`);
    }
    try {
      const funds = await this.call('GET', '/user/margins');
      result.availableFunds = funds.equity?.available?.live_balance ?? funds.equity?.net;
    } catch { /* optional */ }
    return result;
  }

  async account() {
    const [funds, positions] = await Promise.all([this.call('GET', '/user/margins'), this.call('GET', '/portfolio/positions')]);
    return {
      currency: 'INR', cash: funds.equity?.available?.cash, buyingPower: funds.equity?.available?.live_balance ?? funds.equity?.net,
      equity: funds.equity?.net,
      positions: (positions.net || []).filter((p) => p.quantity !== 0).map((p) => ({
        symbol: p.tradingsymbol, exchange: p.exchange, quantity: p.quantity, averagePrice: p.average_price,
        lastPrice: p.last_price, unrealizedPnL: p.unrealised ?? p.pnl,
      })),
      asOf: new Date().toISOString(),
    };
  }
}
