// App state: paper engine, simulator, watchlist, settings, the Paper/Live switch and live-broker data.

import { Catalog, DEFAULT_WATCHLIST } from '../core/catalog.js';
import { MarketSimulator, simulatorPrices } from '../core/simulator.js';
import { PaperTradingEngine } from '../core/engine.js';
import { randomSeed } from '../core/random.js';
import { buildState, decodeState, defaultSettings } from '../core/state.js';
import { displayName, isExpired, quantityDescription, tickAt } from '../core/instrument.js';
import { BackendClient, OrderSubmissionCoordinator, broker as brokerInfo, describeError, isTerminal, livePayload, supportsInstrument } from '../core/live.js';
import * as Format from '../core/format.js';
import { roundToTick } from '../core/decimal.js';

export class LiveModel {
  constructor(platform, onChange) {
    this.platform = platform;
    this.onChange = onChange;
    this.client = new BackendClient((market, method, path, { query, body } = {}) => platform.brokers.request({ market, method, path, query, body }));
    this.config = { encryption: false, IN: null, US: null };
    this.connections = { IN: { state: 'notConfigured' }, US: { state: 'notConfigured' } };
    this.quotes = new Map();
    this.quoteHistory = new Map();
    this.orders = [];
    this.accounts = { IN: null, US: null };
    this.coordinators = new Map();
    this.lastError = null;
    this.polling = false;
  }

  changed() { this.onChange?.(); }

  async restore() {
    this.config = await this.platform.brokers.list();
    for (const market of ['IN', 'US']) {
      if (this.config[market]?.hasToken && brokerInfo(this.config[market].broker)?.implemented) this.refreshCapabilities(market);
    }
  }

  selection(market) { return this.config[market]; }
  capabilities(market) { return this.connections[market].state === 'connected' ? this.connections[market].caps : null; }
  isConnected(market) { return !!this.capabilities(market); }

  /** Saves the selection (token encrypted by the main process) and asks the backend what this account supports. */
  async connect(market, brokerID, backendURL, token) {
    const info = brokerInfo(brokerID);
    if (!info?.implemented) {
      this.connections[market] = { state: 'failed', message: `${info?.name ?? brokerID} isn't supported yet. Paper trading is still available.` };
      this.changed();
      return;
    }
    const saved = await this.platform.brokers.save({ market, broker: brokerID, backendURL, token });
    if (!saved.ok) {
      this.connections[market] = { state: 'failed', message: saved.message };
      this.changed();
      return;
    }
    this.config = saved;
    if (!saved[market]?.hasToken) {
      this.connections[market] = { state: 'failed', message: 'Enter the app token from your backend configuration (APP_TOKEN in backend/.env).' };
      this.changed();
      return;
    }
    await this.refreshCapabilities(market);
  }

  async refreshCapabilities(market) {
    this.connections[market] = { state: 'connecting' };
    this.changed();
    try {
      const caps = await this.client.capabilities(market);
      const expected = this.config[market]?.broker;
      if (caps.broker !== expected) {
        this.connections[market] = { state: 'failed', message: `The backend is configured for ${brokerInfo(caps.broker)?.name ?? caps.broker}, not ${brokerInfo(expected)?.name ?? expected}.` };
      } else {
        this.connections[market] = { state: 'connected', caps };
      }
    } catch (error) {
      this.connections[market] = { state: 'failed', message: describeError(error) };
    }
    this.changed();
  }

  async disconnect(market) {
    this.config = await this.platform.brokers.remove(market);
    this.connections[market] = { state: 'notConfigured' };
    this.accounts[market] = null;
    this.changed();
  }

  async search(query, market) {
    const caps = this.capabilities(market);
    if (!caps) return [];
    try {
      return (await this.client.search(query, market)).filter((i) => supportsInstrument(caps, i) || i.kind === 'index');
    } catch (error) {
      this.lastError = describeError(error);
      return [];
    }
  }

  /** Fetches quotes for the instruments on screen. */
  async pollQuotes(instruments, market) {
    if (this.polling || !instruments.length || !this.isConnected(market)) return;
    this.polling = true;
    try {
      for (const q of await this.client.quotes(instruments, market)) {
        this.quotes.set(q.instrumentID, q);
        const points = this.quoteHistory.get(q.instrumentID) ?? [];
        if (points.at(-1)?.time !== q.timestamp) {
          points.push({ time: q.timestamp, price: q.last });
          if (points.length > 600) points.splice(0, points.length - 600);
          this.quoteHistory.set(q.instrumentID, points);
        }
      }
      this.lastError = null;
    } catch (error) {
      this.lastError = describeError(error);
    } finally {
      this.polling = false;
      this.changed();
    }
  }

  async refreshAccount(market) {
    if (!this.isConnected(market)) return;
    try {
      this.accounts[market] = await this.client.account(market);
      this.lastError = null;
    } catch (error) {
      this.lastError = describeError(error);
    }
    this.changed();
  }

  async futures(underlying) {
    try { return await this.client.futures(underlying.symbol, underlying.market); } catch (error) { this.lastError = describeError(error); return []; }
  }

  async optionChain(underlying, expiry) {
    try { return await this.client.optionChain(underlying.symbol, expiry, underlying.market); } catch (error) { this.lastError = describeError(error); return null; }
  }

  async estimate(request) {
    try { return await this.client.estimate(livePayload(request)); } catch (error) { return { error: describeError(error) }; }
  }

  /** One coordinator per order ticket, kept for the session, so reopening a review can't re-send. */
  coordinator(request) {
    let c = this.coordinators.get(request.clientOrderID);
    if (!c) {
      c = new OrderSubmissionCoordinator(livePayload(request), this.client, {
        onChange: (phase) => {
          if (phase.name === 'submitting' && !this.orders.some((o) => o.clientOrderID === request.clientOrderID)) {
            this.orders.unshift({ clientOrderID: request.clientOrderID, request, status: null, submittedAt: Date.now() });
          }
          if (phase.name === 'submitted') this.record(request, phase.status);
          this.changed();
        },
      });
      this.coordinators.set(request.clientOrderID, c);
    }
    return c;
  }

  record(request, status) {
    const existing = this.orders.find((o) => o.clientOrderID === request.clientOrderID);
    if (existing) existing.status = status;
    else this.orders.unshift({ clientOrderID: request.clientOrderID, request, status, submittedAt: Date.now() });
  }

  async refreshOrders() {
    for (const entry of this.orders) {
      if (isTerminal(entry.status)) continue;
      const market = entry.request.instrument.market;
      try {
        const status = await this.client.orderStatus(entry.clientOrderID, market);
        if (status) entry.status = status;
      } catch (error) {
        this.lastError = describeError(error);
      }
    }
    this.changed();
  }

  async cancel(entry) {
    const market = entry.request.instrument.market;
    if (!entry.status?.brokerOrderID) return;
    try {
      entry.status = await this.client.cancelOrder(entry.status.brokerOrderID, market);
    } catch (error) {
      this.lastError = describeError(error);
    }
    this.changed();
  }
}

export class AppModel {
  constructor(platform, info) {
    this.platform = platform;
    this.info = info;
    this.listeners = new Set();
    this.mode = 'paper'; // always starts in Paper
    this.toast = null;
    this.lastSave = 0;
    this.dirty = false;
    this.known = new Map();
    this.live = new LiveModel(platform, () => this.emit());
  }

  async init(now = Date.now()) {
    const saved = decodeState(await this.platform.loadState());
    const calm = !!this.info.testMode;
    this.settings = saved?.settings ?? defaultSettings();
    if (calm) this.settings.simulation.marketMinutesPerTick = 0.01;
    this.now = now;
    this.catalog = new Catalog(now);
    this.simulator = new MarketSimulator(this.catalog, now, {
      seed: calm ? 7 : randomSeed(), settings: this.settings.simulation, snapshot: saved?.simulator,
    });
    this.engine = new PaperTradingEngine(saved?.paper, { practiceOutsideMarketHours: this.settings.simulation.practiceOutsideMarketHours });
    this.watchlist = saved?.watchlist ?? DEFAULT_WATCHLIST.map((id) => this.catalog.instrument(id)).filter(Boolean)
      .map((instrument) => ({ instrument, addedAt: now }));
    for (const i of this.catalog.underlyings) this.remember(i);
    for (const i of this.catalog.futures) this.remember(i);
    for (const w of this.watchlist) this.remember(w.instrument);
    for (const o of this.engine.state.orders) this.remember(o.instrument);
    for (const p of this.engine.state.positions) this.remember(p.instrument);
    await this.live.restore();
  }

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit() { for (const l of this.listeners) l(); }

  remember(i) { if (i && !this.known.has(i.id)) this.known.set(i.id, i); return i; }
  instrument(id) { return this.known.get(id) ?? this.catalog.instrument(id); }

  get market() { return this.settings.selectedMarket; }
  set market(value) { this.settings.selectedMarket = value; this.markDirty(); }

  // Clock

  tick(at = Date.now()) {
    this.simulator.step(at);
    this.now = at;
    if (this.catalog.futures.some((f) => isExpired(f, at))) {
      this.catalog = new Catalog(at);
      for (const i of this.catalog.futures) this.remember(i);
    }
    const prices = this.prices;
    const settled = this.engine.settleExpired(prices, at);
    const fills = this.engine.process(prices, at);
    const fill = fills.at(-1);
    if (fill) this.showToast(`Filled: ${fill.side.toUpperCase()} ${quantityDescription(fill.instrument, fill.quantity)} ${displayName(fill.instrument)} @ ${Format.price(fill.price, fill.instrument.tickSize)}`);
    const settlement = settled.at(-1);
    if (settlement) this.showToast(`Expired & settled: ${displayName(settlement.instrument)} @ ${Format.price(settlement.price)}`);
    if (fills.length || settled.length) this.saveNow();
    else if (this.dirty && at - this.lastSave > 2000) this.saveNow();
    else if (at - this.lastSave > 15000) this.saveNow();
    if (this.toast && at > this.toast.until) this.toast = null;
    this.emit();
  }

  markDirty() { this.dirty = true; }

  serialize() {
    return JSON.stringify(buildState({
      paper: this.engine.state, watchlist: this.watchlist, simulator: this.simulator.snapshot(), settings: this.settings, now: Date.now(),
    }));
  }

  saveNow() {
    const text = this.serialize();
    this.lastSave = Date.now();
    this.dirty = false;
    this.platform.saveState(text).catch((error) => this.showToast(`Couldn't save: ${error.message}`, true));
  }

  saveSync() {
    try { this.platform.saveStateSync(this.serialize()); } catch { /* closing anyway */ }
  }

  showToast(text, isError = false) {
    this.toast = { text, isError, until: Date.now() + (isError ? 7000 : 4500), id: Math.random() };
  }

  // Prices

  get prices() { return simulatorPrices(this.simulator, this.now); }

  /** Quote for the current mode. Paper → simulator; Live → the broker's feed (null until it arrives). */
  quote(i) {
    if (!i) return null;
    if (this.mode === 'live') return this.live.quotes.get(i.id) ?? null;
    return this.simulator.quote(i, this.now);
  }

  paperQuote(i) { return this.simulator.quote(i, this.now); }

  history(i) {
    if (this.mode === 'live') return this.live.quoteHistory.get(i.id) ?? [];
    return this.simulator.historyFor(i);
  }

  nudge(i, percent) {
    this.simulator.nudge(this.simulator.underlyingIDFor(i), percent, Date.now());
    this.tick();
  }

  // Watchlist

  isWatched(i) { return this.watchlist.some((w) => w.instrument.id === i.id); }

  toggleWatch(i) {
    const index = this.watchlist.findIndex((w) => w.instrument.id === i.id);
    if (index >= 0) this.watchlist.splice(index, 1);
    else this.watchlist.push({ instrument: i, addedAt: Date.now() });
    this.saveNow();
    this.emit();
  }

  moveWatch(id, delta) {
    const items = this.watchlist.filter((w) => w.instrument.market === this.market);
    const index = items.findIndex((w) => w.instrument.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= items.length) return;
    [items[index], items[target]] = [items[target], items[index]];
    this.watchlist = [...this.watchlist.filter((w) => w.instrument.market !== this.market), ...items];
    this.saveNow();
    this.emit();
  }

  // Paper orders

  preview(request) {
    const q = this.paperQuote(request.instrument);
    if (!q) return null;
    return this.engine.preview(request, q, this.prices, this.now);
  }

  /** Places a paper order. Submitting the same ticket again returns the existing order. */
  placePaperOrder(request) {
    const existing = this.engine.order(request.clientOrderID);
    if (existing) return { order: existing, duplicate: true };
    const q = this.paperQuote(request.instrument);
    if (!q) return { error: 'No price available for this instrument.' };
    try {
      const order = this.engine.submit(request, q, this.prices, Date.now());
      if (order.status === 'filled') {
        this.showToast(`Filled: ${order.side.toUpperCase()} ${quantityDescription(order.instrument, order.quantity)} ${displayName(order.instrument)} @ ${Format.price(order.fillPrice, order.instrument.tickSize)}`);
      }
      this.remember(order.instrument);
      this.saveNow();
      this.emit();
      return { order };
    } catch (error) {
      return { error: error.message };
    }
  }

  cancel(orderID) {
    try {
      this.engine.cancel(orderID, Date.now());
      this.saveNow();
    } catch (error) {
      this.showToast(error.message, true);
    }
    this.emit();
  }

  summary(currency) { return this.engine.summary(currency, this.prices); }

  async resetPaperAccount() {
    this.engine.reset();
    this.saveNow();
    this.showToast('Paper account reset: ₹10,00,000 and $100,000.');
    this.emit();
  }

  setSimulation(changes) {
    Object.assign(this.settings.simulation, changes);
    this.simulator.settings = { ...this.settings.simulation };
    this.engine.practiceOutsideMarketHours = this.settings.simulation.practiceOutsideMarketHours;
    this.saveNow();
    this.emit();
  }

  // Instruments

  optionExpiries(underlying) { return this.catalog.optionExpiries(underlying.id, this.now); }

  optionChain(underlying, expiry) {
    const center = this.paperQuote(underlying)?.last ?? 0;
    const rows = this.catalog.optionChain(underlying.id, expiry, center, 10);
    for (const r of rows) { this.remember(r.call); this.remember(r.put); }
    return rows;
  }

  /** Limit price rounded to the instrument's tick. */
  roundLimit(i, value) {
    return roundToTick(value, tickAt(i, value));
  }
}
