// Live trading: brokers, backend responses, and safe order submission.
//
// The desktop app talks to the TradeDesk backend (backend/ in this repository), which holds the broker's API keys.
// The app itself stores only the backend URL and an app token (encrypted with Windows DPAPI).

import { normalizeInstrument } from './instrument.js';

export const BROKERS = [
  { id: 'zerodha', market: 'IN', name: 'Zerodha (Kite Connect)', docs: 'https://kite.trade/docs/connect/v3/', implemented: true,
    scope: 'NSE, BSE, NFO, BFO, MCX, CDS · stocks, futures, options · MARKET/LIMIT/SL/SL-M' },
  { id: 'upstox', market: 'IN', name: 'Upstox', docs: 'https://upstox.com/developer/api-documentation/' },
  { id: 'angelOne', market: 'IN', name: 'Angel One (SmartAPI)', docs: 'https://smartapi.angelbroking.com/docs' },
  { id: 'dhan', market: 'IN', name: 'Dhan (DhanHQ)', docs: 'https://dhanhq.co/docs/v2/' },
  { id: 'fyers', market: 'IN', name: 'Fyers', docs: 'https://myapi.fyers.in/docsv3' },
  { id: 'icicidirect', market: 'IN', name: 'ICICI Direct (Breeze)', docs: 'https://api.icicidirect.com/breezeapi/documents/index.html' },
  { id: 'alpaca', market: 'US', name: 'Alpaca', docs: 'https://docs.alpaca.markets/', implemented: true,
    scope: 'US stocks & ETFs, US equity options (no futures) · market/limit/stop/stop-limit' },
  { id: 'interactiveBrokers', market: 'US', name: 'Interactive Brokers', docs: 'https://www.interactivebrokers.com/campus/ibkr-api-page/cpapi-v1/' },
  { id: 'schwab', market: 'US', name: 'Charles Schwab', docs: 'https://developer.schwab.com/' },
  { id: 'tastytrade', market: 'US', name: 'tastytrade', docs: 'https://developer.tastytrade.com/' },
  { id: 'tradier', market: 'US', name: 'Tradier', docs: 'https://documentation.tradier.com/' },
].map((b) => ({ implemented: false, scope: 'Stocks, futures and options (adapter not built yet)', ...b }));

export const broker = (id) => BROKERS.find((b) => b.id === id) ?? null;
export const brokersFor = (market) => BROKERS.filter((b) => b.market === market);

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** 20 characters: fits Kite's `tag` (max 20) and Alpaca's `client_order_id` (max 128). One per order ticket. */
export function newClientOrderID() {
  const bytes = new Uint8Array(18);
  globalThis.crypto.getRandomValues(bytes);
  return `TD${[...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('')}`;
}

/** Order sent to the backend. quantity = shares/lots/contracts; units = quantity × lot size (what Indian brokers expect). */
export function livePayload(request) {
  const i = request.instrument;
  const payload = {
    clientOrderID: request.clientOrderID, market: i.market, symbol: i.symbol, exchange: i.exchange, kind: i.kind,
    side: request.side, type: request.type, quantity: request.quantity, units: request.quantity * i.lotSize,
  };
  if (request.type === 'limit') payload.limitPrice = request.limitPrice;
  return payload;
}

export const supportsInstrument = (caps, i) => !!caps && caps.exchanges.includes(i.exchange) && caps.instrumentKinds.includes(i.kind);
export const supportsOrderType = (caps, type) => !!caps && caps.orderTypes.includes(type);
export const dataSource = (caps, kind) => caps?.marketData?.[kind] ?? null;

export const TERMINAL_STATES = ['filled', 'cancelled', 'rejected', 'expired'];
export const isTerminal = (status) => !!status && TERMINAL_STATES.includes(status.state);

/**
 * kinds: transport (no response: the order may or may not have reached the broker), server (5xx), rejected (the
 * broker refused; nothing was placed), duplicate (this client order ID is already known), unauthorized,
 * notConfigured, decoding.
 */
export class BrokerError extends Error {
  constructor(kind, message, status = null) {
    super(message);
    this.kind = kind;
    this.status = status;
  }

  /** True when the order's fate is unknown and the broker must be asked before any retry. */
  get outcomeIsUnknown() {
    return ['transport', 'server', 'decoding', 'duplicate'].includes(this.kind);
  }

  get description() {
    switch (this.kind) {
      case 'transport': return `Connection problem: ${this.message}`;
      case 'server': return `Server error ${this.status}: ${this.message}`;
      case 'rejected': return `Rejected by broker: ${this.message}`;
      case 'duplicate': return `Already submitted: ${this.message}`;
      case 'unauthorized': return `Not authorised: ${this.message}`;
      case 'notConfigured': return 'Connect a broker first.';
      default: return `Unexpected response: ${this.message}`;
    }
  }
}

export function describeError(error) {
  return error instanceof BrokerError ? error.description : (error?.message ?? String(error));
}

/**
 * Turns a backend HTTP response into data or a BrokerError, the same way for every call.
 * 404 is returned to the caller (it means "no such order" for order lookups).
 */
export function interpretResponse(response) {
  if (response.transportError) throw new BrokerError('transport', response.transportError);
  const { status, body } = response;
  const message = body?.error?.message ?? (typeof body === 'string' && body ? body : `HTTP ${status}`);
  if ((status >= 200 && status < 300) || status === 404) return { status, body };
  if (status === 401 || status === 403) throw new BrokerError('unauthorized', message, status);
  if (status === 409) throw new BrokerError('duplicate', message, status);
  if (status >= 400 && status < 500) throw new BrokerError('rejected', message, status);
  throw new BrokerError('server', message, status);
}

function requireObject(body, key) {
  if (!body || typeof body !== 'object' || (key && !(key in body))) throw new BrokerError('decoding', `missing ${key ?? 'body'}`);
  return key ? body[key] : body;
}

function normalizeQuote(q) {
  return { ...q, timestamp: typeof q.timestamp === 'number' ? q.timestamp : Date.parse(q.timestamp) || Date.now() };
}

/**
 * Typed client over a `send(method, path, {query, body})` transport that returns { status, body } or
 * { transportError }. In the desktop app the transport is the main process, which adds the backend URL and token.
 */
export class BackendClient {
  constructor(send) { this.send = send; }

  async call(market, method, rest, options = {}) {
    return interpretResponse(await this.send(market, method, `/v1/markets/${market}/${rest}`, options));
  }

  async capabilities(market) {
    const { status, body } = await this.call(market, 'GET', 'capabilities');
    if (status === 404) throw new BrokerError('notConfigured', 'Broker not configured on the backend');
    return requireObject(body);
  }

  async search(query, market) {
    const { body } = await this.call(market, 'GET', 'search', { query: { q: query } });
    return requireObject(body, 'instruments').map(normalizeInstrument).filter(Boolean);
  }

  async quotes(instruments, market) {
    if (!instruments.length) return [];
    const symbols = instruments.map((i) => `${i.exchange}:${i.symbol}`).join(',');
    const { body } = await this.call(market, 'GET', 'quotes', { query: { symbols } });
    return requireObject(body, 'quotes').map(normalizeQuote);
  }

  async placeOrder(payload) {
    const { status, body } = await this.call(payload.market, 'POST', 'orders', { body: payload });
    if (status === 404) throw new BrokerError('notConfigured', 'Broker not configured on the backend');
    return requireObject(body, 'order');
  }

  /** null means the broker has no order with this client order ID. */
  async orderStatus(clientOrderID, market) {
    const { status, body } = await this.call(market, 'GET', `orders/by-client-id/${encodeURIComponent(clientOrderID)}`);
    if (status === 404) return null;
    return requireObject(body, 'order');
  }

  async cancelOrder(brokerOrderID, market) {
    const { body } = await this.call(market, 'DELETE', `orders/${encodeURIComponent(brokerOrderID)}`);
    return requireObject(body, 'order');
  }

  async futures(underlying, market) {
    const { body } = await this.call(market, 'GET', 'futures', { query: { underlying } });
    return requireObject(body, 'instruments').map(normalizeInstrument).filter(Boolean);
  }

  async optionChain(underlying, expiry, market) {
    const query = { underlying };
    if (expiry) query.expiry = new Date(expiry).toISOString();
    const { body } = await this.call(market, 'GET', 'options/chain', { query });
    requireObject(body, 'rows');
    const chain = body;
    return {
      underlying: chain.underlying,
      expiries: (chain.expiries ?? []).map((e) => Date.parse(e)),
      expiry: chain.expiry ? Date.parse(chain.expiry) : null,
      rows: chain.rows.map((r) => ({ strike: Number(r.strike), call: normalizeInstrument(r.call), put: normalizeInstrument(r.put) }))
        .filter((r) => r.call && r.put),
    };
  }

  async estimate(payload) {
    const { body } = await this.call(payload.market, 'POST', 'orders/estimate', { body: payload });
    return requireObject(body);
  }

  async account(market) {
    const { body } = await this.call(market, 'GET', 'account');
    return requireObject(body);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Submits one live order safely. One coordinator exists per reviewed order ticket and keeps the same client order ID
 * for its whole life, so:
 * - double clicks can't send twice: submit() is ignored while a submission is in flight or after it succeeded;
 * - if the connection drops mid-submission the outcome is unknown: the coordinator asks the broker (via the backend)
 *   for an order with this client order ID before anything else. Found → shown as placed. Only when the broker
 *   confirms there is no such order does a retry become possible, with the same client order ID.
 *
 * phase: { name: 'ready' | 'submitting' | 'submitted' | 'rejected' | 'outcomeUnknown' | 'reconciling' | 'safeToRetry',
 *          status?, message? }
 */
export class OrderSubmissionCoordinator {
  constructor(payload, service, { confirmationChecks = 3, checkDelayMs = 1000, wait = sleep, onChange = null } = {}) {
    this.payload = payload;
    this.service = service;
    this.confirmationChecks = Math.max(1, confirmationChecks);
    this.checkDelayMs = checkDelayMs;
    this.wait = wait;
    this.onChange = onChange;
    this.sendCount = 0;
    this._phase = { name: 'ready' };
  }

  get phase() { return this._phase; }
  set phase(value) {
    this._phase = value;
    this.onChange?.(value);
  }

  get canSubmit() { return this.phase.name === 'ready' || this.phase.name === 'safeToRetry'; }

  async submit() {
    if (!this.canSubmit) return;
    this.phase = { name: 'submitting' };
    this.sendCount += 1;
    try {
      const status = await this.service.placeOrder(this.payload);
      this.phase = status.state === 'rejected'
        ? { name: 'rejected', message: status.message ?? 'Rejected by broker' }
        : { name: 'submitted', status };
    } catch (error) {
      if (error instanceof BrokerError && !error.outcomeIsUnknown) {
        this.phase = { name: 'rejected', message: error.description };
      } else {
        this.phase = { name: 'outcomeUnknown', message: describeError(error) };
        await this.reconcile();
      }
    }
  }

  /** Asks the broker whether the order exists: submitted if found, safeToRetry if it confirms none, else unknown. */
  async reconcile() {
    if (this.phase.name !== 'outcomeUnknown') return;
    this.phase = { name: 'reconciling' };
    for (let attempt = 1; attempt <= this.confirmationChecks; attempt += 1) {
      let status;
      try {
        status = await this.service.orderStatus(this.payload.clientOrderID, this.payload.market);
      } catch (error) {
        this.phase = {
          name: 'outcomeUnknown',
          message: `Couldn't confirm the order with the broker (${describeError(error)}). Check again before retrying.`,
        };
        return;
      }
      if (status) {
        this.phase = { name: 'submitted', status };
        return;
      }
      if (attempt < this.confirmationChecks) await this.wait(this.checkDelayMs);
    }
    this.phase = { name: 'safeToRetry' };
  }
}

/** Backend URL rules: https everywhere, plain http only for this computer (localhost / 127.0.0.1). */
export function validateBackendURL(text) {
  let url;
  try { url = new URL(String(text ?? '').trim()); } catch { return { ok: false, message: 'Enter your backend address, e.g. http://127.0.0.1:8787' }; }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) {
    return { ok: true, url: url.origin + url.pathname.replace(/\/+$/, '') };
  }
  return { ok: false, message: 'Use https:// for a remote backend. Plain http:// is allowed only for 127.0.0.1 (this computer).' };
}
