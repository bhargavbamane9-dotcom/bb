// Controller: owns UI state, handles clicks and typing, runs the 1-second market clock and live polling.

import { AppModel } from './model.js';
import { renderApp } from './views.js';
import { morph } from './morph.js';
import { platform } from './platform.js';
import { newClientOrderID } from '../core/live.js';
import { parseNumber, isMultipleOfTick } from '../core/decimal.js';
import { isDerivative, tickAt } from '../core/instrument.js';
import { supportsOrderType } from '../core/live.js';

const root = document.getElementById('root');
const ui = {
  tab: 'watchlist',
  stacks: { watchlist: [], markets: [], orders: [], portfolio: [] },
  search: '',
  searchBusy: false,
  liveResults: [],
  modal: null,
  chainExpiry: new Map(),
  liveFutures: new Map(),
  liveChains: new Map(),
  brokerForms: { IN: {}, US: {} },
};
let model;
let scheduled = false;
let searchTimer = null;

function render() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    morph(root, renderApp(model, ui));
  });
}

function brokerForm(market) {
  const sel = model.live.selection(market);
  return { broker: sel?.broker ?? (market === 'IN' ? 'zerodha' : 'alpaca'), url: sel?.backendURL ?? '', token: '' };
}

// ---------------------------------------------------------------- navigation

function currentPage() { return ui.stacks[ui.tab].at(-1) ?? null; }

function openInstrument(id) {
  const i = model.instrument(id);
  if (!i) return;
  ui.search = '';
  ui.liveResults = [];
  const stack = ui.stacks[ui.tab];
  if (stack.at(-1)?.id !== id) stack.push({ id });
  root.querySelector('.content')?.scrollTo?.(0, 0);
  ensureLiveData();
}

function setTab(tab) {
  if (ui.tab === tab) ui.stacks[tab] = [];
  ui.tab = tab;
  if (model.mode === 'live') {
    if (tab === 'portfolio') model.live.refreshAccount(model.market);
    if (tab === 'orders') model.live.refreshOrders();
  }
}

// ---------------------------------------------------------------- order ticket

function openTicket(id, side, quantity = 1) {
  const i = model.instrument(id);
  if (!i) return;
  const q = model.quote(i);
  const live = model.mode === 'live';
  const caps = live ? model.live.capabilities(i.market) : null;
  const orderType = !live || supportsOrderType(caps, 'market') ? 'market' : 'limit';
  ui.modal = {
    type: 'ticket', instrumentId: id, side, orderType, quantity: String(quantity),
    limit: q ? String(model.roundLimit(i, q.last)) : '', clientOrderID: newClientOrderID(), error: null,
  };
}

function ticketRequest(t) {
  const i = model.instrument(t.instrumentId);
  const quantity = parseNumber(t.quantity);
  if (!Number.isInteger(quantity) || quantity < 1) return { error: `Enter a whole number of ${i.kind === 'stock' || i.kind === 'etf' ? 'shares' : i.market === 'IN' ? 'lots' : 'contracts'} (at least 1).` };
  let limitPrice = null;
  if (t.orderType === 'limit') {
    limitPrice = parseNumber(t.limit);
    if (!(limitPrice > 0)) return { error: 'Enter a limit price above zero.' };
    const tick = tickAt(i, limitPrice);
    if (!isMultipleOfTick(limitPrice, tick)) return { error: `The limit price must be a multiple of the tick size ${tick}.` };
  }
  return { request: { clientOrderID: t.clientOrderID, instrument: i, side: t.side, type: t.orderType, quantity, limitPrice } };
}

function quickLimit(kind) {
  const t = ui.modal;
  const i = model.instrument(t.instrumentId);
  const q = model.quote(i);
  if (!q) return;
  const value = { 'bid-1': q.bid * 0.99, bid: q.bid, mid: (q.bid + q.ask) / 2, ask: q.ask, 'ask+1': q.ask * 1.01 }[kind];
  t.limit = String(model.roundLimit(i, value));
  t.error = null;
}

function review() {
  const { request, error } = ticketRequest(ui.modal);
  if (error) { ui.modal.error = error; return; }
  const ticket = { ...ui.modal };
  if (model.mode === 'live') {
    const reviewState = { type: 'review', live: true, request, ticket, acknowledged: false, estimate: null };
    ui.modal = reviewState;
    model.live.estimate(request).then((estimate) => {
      reviewState.estimate = estimate;
      render();
    });
  } else {
    ui.modal = { type: 'review', request, ticket, result: null };
  }
}

function editTicket() {
  const r = ui.modal;
  const ticket = { ...r.ticket, type: 'ticket', error: null };
  const c = model.live.coordinators.get(r.request.clientOrderID);
  // A ticket that was already sent and then confirmed not placed (or rejected) gets a fresh ID once edited,
  // because the backend refuses the same ID with different order details.
  if (c && c.sendCount > 0) ticket.clientOrderID = newClientOrderID();
  ui.modal = ticket;
}

function reviewBusy() {
  const m = ui.modal;
  if (m?.type !== 'review' || !m.live) return false;
  const phase = model.live.coordinators.get(m.request.clientOrderID)?.phase.name;
  return phase === 'submitting' || phase === 'reconciling';
}

// ---------------------------------------------------------------- live data

function visibleInstruments() {
  const found = new Map();
  const add = (i) => { if (i && i.market === model.market) found.set(i.id, i); };
  const top = currentPage();
  if (top) {
    const i = model.instrument(top.id);
    add(i);
    if (i?.underlyingID) add(model.instrument(i.underlyingID));
    for (const f of ui.liveFutures.get(top.id)?.list ?? []) add(f);
    for (const r of ui.liveChains.get(top.id)?.rows ?? []) { add(r.call); add(r.put); }
  } else if (ui.tab === 'watchlist') {
    for (const w of model.watchlist) add(w.instrument);
  } else if (ui.tab === 'markets') {
    for (const i of model.catalog.underlyingsIn(model.market)) add(i);
  }
  if (ui.modal?.type === 'ticket') add(model.instrument(ui.modal.instrumentId));
  for (const i of ui.liveResults) add(i);
  return [...found.values()].slice(0, 120);
}

async function loadLiveChain(i, expiry) {
  ui.liveChains.set(i.id, { ...(ui.liveChains.get(i.id) ?? {}), loading: true });
  render();
  const chain = await model.live.optionChain(i, expiry);
  for (const r of chain?.rows ?? []) { model.remember(r.call); model.remember(r.put); }
  ui.liveChains.set(i.id, chain ? { ...chain, loading: false } : { loading: false, rows: null });
  render();
}

async function ensureLiveData() {
  if (model.mode !== 'live') return;
  const top = currentPage();
  const i = top && model.instrument(top.id);
  if (!i || isDerivative(i)) return;
  const caps = model.live.capabilities(i.market);
  if (!caps) return;
  if (caps.instrumentKinds.includes('future') && !ui.liveFutures.has(i.id)) {
    ui.liveFutures.set(i.id, { loading: true, list: [] });
    const list = await model.live.futures(i);
    for (const f of list) model.remember(f);
    ui.liveFutures.set(i.id, { loading: false, list });
    render();
  }
  if (caps.instrumentKinds.includes('option') && !ui.liveChains.has(i.id)) loadLiveChain(i, null);
}

function liveSearch() {
  clearTimeout(searchTimer);
  if (model.mode !== 'live' || !ui.search.trim()) { ui.searchBusy = false; return; }
  ui.searchBusy = true;
  const query = ui.search;
  searchTimer = setTimeout(async () => {
    const results = await model.live.search(query, model.market);
    if (query !== ui.search) return;
    for (const i of results) model.remember(i);
    ui.liveResults = results;
    ui.searchBusy = false;
    render();
  }, 300);
}

// ---------------------------------------------------------------- actions

const actions = {
  market: (d) => {
    if (d.market !== model.market) ui.stacks = { watchlist: [], markets: [], orders: [], portfolio: [] };
    model.market = d.market; ui.search = ''; ui.liveResults = []; model.saveNow(); if (model.mode === 'live' && ui.tab === 'portfolio') model.live.refreshAccount(d.market); },
  tab: (d) => setTab(d.tab),
  open: (d) => openInstrument(d.id),
  back: () => { ui.stacks[ui.tab].pop(); },
  watch: (d) => model.toggleWatch(model.instrument(d.id)),
  moveWatch: (d) => model.moveWatch(d.id, Number(d.delta)),
  nudge: (d) => model.nudge(model.instrument(d.id), Number(d.percent)),
  hideIntro: () => { model.settings.hideIntro = true; model.saveNow(); },
  learn: () => { ui.modal = { type: 'learn' }; },
  settings: () => {
    ui.brokerForms = { IN: brokerForm('IN'), US: brokerForm('US') };
    ui.modal = { type: 'settings' };
  },
  ticket: (d) => openTicket(d.id, d.side),
  ticketSide: (d) => { ui.modal.side = d.side; },
  ticketType: (d) => {
    ui.modal.orderType = d.type;
    if (d.type === 'limit' && !ui.modal.limit) quickLimit('mid');
    ui.modal.error = null;
  },
  qtyStep: (d) => {
    const current = parseNumber(ui.modal.quantity);
    ui.modal.quantity = String(Math.max(1, (Number.isInteger(current) ? current : 1) + Number(d.delta)));
    ui.modal.error = null;
  },
  quickLimit: (d) => quickLimit(d.kind),
  review: () => review(),
  editTicket: () => editTicket(),
  placePaper: () => { ui.modal.result = model.placePaperOrder(ui.modal.request); },
  placeLive: async () => {
    const m = ui.modal;
    if (!m.acknowledged) return;
    const c = model.live.coordinator(m.request);
    await c.submit();
  },
  reconcileReview: async () => {
    await model.live.coordinators.get(ui.modal.request.clientOrderID)?.reconcile();
  },
  reconcile: async (d) => { await model.live.coordinators.get(d.id)?.reconcile(); },
  cancelOrder: (d) => model.cancel(d.id),
  cancelLive: async (d) => {
    const entry = model.live.orders.find((o) => o.clientOrderID === d.id);
    if (entry) await model.live.cancel(entry);
  },
  closePosition: (d) => {
    const p = model.engine.position(d.id);
    if (p) openTicket(d.id, p.quantity > 0 ? 'sell' : 'buy', Math.abs(p.quantity));
  },
  goOrders: () => { ui.modal = null; ui.tab = 'orders'; ui.stacks.orders = []; },
  closeModal: () => { if (!reviewBusy()) ui.modal = null; },
  backdrop: () => { if (['learn', 'settings', 'confirm'].includes(ui.modal?.type)) ui.modal = null; },
  setMode: (d) => {
    if (d.mode === model.mode) return;
    if (d.mode === 'live') {
      ui.modal = { type: 'confirm', action: 'switchLive', title: 'Switch to Live trading?',
        message: 'Orders you place will be sent to your broker and use real money. Prices will come from your broker. Paper positions stay saved and come back when you switch to Paper.',
        confirmLabel: 'Switch to Live', danger: true };
    } else {
      model.mode = 'paper';
      ui.liveResults = [];
    }
  },
  resetPaper: () => {
    ui.modal = { type: 'confirm', action: 'resetPaper', title: 'Reset the paper account?',
      message: 'This deletes all paper orders, executions and positions and restores ₹10,00,000 and $100,000. Live trading is not affected.',
      confirmLabel: 'Reset paper account', danger: true };
  },
  disconnect: (d) => {
    ui.modal = { type: 'confirm', action: 'disconnect', market: d.market, title: 'Disconnect broker?',
      message: 'The saved backend address and app token for this market are removed from this computer.', confirmLabel: 'Disconnect', danger: true };
  },
  confirm: async () => {
    const m = ui.modal;
    if (m.action === 'switchLive') {
      model.mode = 'live';
      ui.search = '';
      ui.modal = { type: 'settings' };
      ensureLiveData();
    } else if (m.action === 'resetPaper') {
      await model.resetPaperAccount();
      ui.modal = { type: 'settings' };
    } else if (m.action === 'disconnect') {
      await model.live.disconnect(m.market);
      ui.brokerForms[m.market] = brokerForm(m.market);
      ui.modal = { type: 'settings' };
    }
  },
  connect: async (d) => {
    const form = ui.brokerForms[d.market];
    const token = form.token;
    form.token = '';
    await model.live.connect(d.market, form.broker, form.url, token);
    ui.brokerForms[d.market] = { ...brokerForm(d.market), broker: form.broker, url: model.live.selection(d.market)?.backendURL ?? form.url };
    ensureLiveData();
  },
  kiteLogin: (d) => platform.brokers.openLogin(d.market),
  openDocs: (d) => platform.openExternal(d.url),
  refreshLiveOrders: () => model.live.refreshOrders(),
  refreshAccount: () => model.live.refreshAccount(model.market),
  chainExpiry: (d) => {
    ui.chainExpiry.set(d.id, Number(d.index));
    if (model.mode === 'live') loadLiveChain(model.instrument(d.id), Number(d.date));
  },
};

function setModel(path, target) {
  const value = target.type === 'checkbox' ? target.checked : target.value;
  const [scope, a, b] = path.split('.');
  if (scope === 'search') {
    ui.search = value;
    liveSearch();
  } else if (scope === 'ticket' && ui.modal?.type === 'ticket') {
    ui.modal[a] = value;
    ui.modal.error = null;
  } else if (scope === 'review' && ui.modal?.type === 'review') {
    ui.modal[a] = value;
  } else if (scope === 'settings') {
    if (a === 'speed') model.setSimulation({ marketMinutesPerTick: Number(value) });
    if (a === 'practice') model.setSimulation({ practiceOutsideMarketHours: value });
  } else if (scope === 'broker') {
    ui.brokerForms[a][b] = value;
  }
  render();
}

async function run(name, data) {
  const action = actions[name];
  if (!action) return;
  try {
    const pending = action(data);
    render();
    if (pending?.then) {
      await pending;
      render();
    }
  } catch (error) {
    console.error(error);
    model.showToast(`Something went wrong: ${error.message}`, true);
    render();
  }
}

document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-action]');
  if (!el || el.disabled) return;
  event.preventDefault();
  run(el.dataset.action, { ...el.dataset });
});

document.addEventListener('input', (event) => {
  const el = event.target.closest('[data-model]');
  if (el && el.tagName === 'INPUT' && el.type !== 'checkbox') setModel(el.dataset.model, el);
});

document.addEventListener('change', (event) => {
  const el = event.target.closest('[data-model]');
  if (el && (el.tagName === 'SELECT' || el.type === 'checkbox')) setModel(el.dataset.model, el);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (ui.modal) run('closeModal', {});
    else if (ui.search) { ui.search = ''; render(); }
  } else if (event.key === 'Enter') {
    const model_ = event.target.dataset?.model ?? '';
    if (model_ === 'search') {
      const first = root.querySelector('[data-testid^="search-result-"]');
      if (first) run('open', { id: first.dataset.id });
    } else if (model_.startsWith('ticket.')) {
      run('review', {});
    }
  }
});

window.addEventListener('beforeunload', () => model?.saveSync());
window.addEventListener('error', (event) => {
  if (!model) return;
  model.showToast(`Unexpected error: ${event.message}`, true);
  render();
});

async function start() {
  const info = await platform.info();
  model = new AppModel(platform, info);
  await model.init();
  ui.brokerForms = { IN: brokerForm('IN'), US: brokerForm('US') };
  model.subscribe(render);
  render();
  setInterval(() => model.tick(), 1000);
  setInterval(() => {
    if (model.mode !== 'live') return;
    model.live.pollQuotes(visibleInstruments(), model.market);
    ensureLiveData();
  }, 2000);
  setInterval(() => {
    if (model.mode === 'live' && model.live.orders.some((o) => o.status && !['filled', 'cancelled', 'rejected', 'expired'].includes(o.status.state))) model.live.refreshOrders();
  }, 10000);
  document.body.dataset.ready = 'true';
}

start().catch((error) => {
  console.error(error);
  root.innerHTML = `<div class="loading">TradeDesk could not start: ${String(error.message).replace(/[<>&]/g, '')}</div>`;
});
