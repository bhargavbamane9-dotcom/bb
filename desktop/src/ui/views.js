// HTML for every screen. Pure functions of (model, ui): the controller re-renders and patches the DOM.

import * as Format from '../core/format.js';
import { MARKETS, exchangeName, KIND_LABELS, PRICE_SOURCE_LABELS } from '../core/market.js';
import { SCHEDULES, marketStatus } from '../core/schedule.js';
import {
  currencyOf, displayName, contractDescription, sizeDescription, quantityDescription, quantityUnit, isTradable, isExpired,
  timeZoneOf, isDerivative, unitsPerContract,
} from '../core/instrument.js';
import { REQUIREMENT_LABELS, unrealizedPnL, marketValue } from '../core/engine.js';
import { brokersFor, broker as brokerInfo, supportsInstrument, supportsOrderType, dataSource } from '../core/live.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const attr = (name, value) => (value === undefined || value === null || value === false ? '' : ` ${name}="${esc(value === true ? '' : value)}"`);
const cls = (...names) => names.filter(Boolean).join(' ');
const px = (i, v) => (v === null || v === undefined ? '—' : Format.price(v, i.tickSize));
const dir = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'flat');

function sourceBadge(q, model) {
  if (!q) return `<span class="badge src-none" title="No market data for this instrument from your broker">${model.mode === 'live' ? 'NO DATA' : '—'}</span>`;
  const label = PRICE_SOURCE_LABELS[q.source] ?? String(q.source).toUpperCase();
  return `<span class="badge src-${esc(q.source)}" data-testid="price-source">${esc(label)}${q.sourceDetail ? ` · ${esc(q.sourceDetail)}` : ''}</span>`;
}

function statusLine(model, i) {
  const s = marketStatus(i.schedule, model.now);
  const sched = SCHEDULES[i.schedule];
  return `<span class="meta">${esc(exchangeName(i.exchange))} · ${esc(currencyOf(i))} · ${esc(sched.shortHours)} · <span class="${s.isOpen ? 'open' : 'closed'}">${esc(s.label)}</span></span>`;
}

const changeOf = (q) => (q ? { abs: q.last - q.previousClose, pct: q.previousClose ? ((q.last - q.previousClose) / q.previousClose) * 100 : 0 } : null);

// ---------------------------------------------------------------- shell

export function renderApp(model, ui) {
  const live = model.mode === 'live';
  const openCount = model.engine.openOrders.length;
  return `
  <div class="app ${live ? 'mode-live' : 'mode-paper'}">
    <div class="banner" data-testid="mode-banner">${live
    ? '● LIVE TRADING · real money · orders go to your broker'
    : 'PAPER TRADING · virtual money · prices are simulated'}</div>
    <header class="topbar">
      <div class="brand">TradeDesk</div>
      <div class="segmented market-switch" role="tablist">
        ${['IN', 'US'].map((m) => `<button class="${cls(model.market === m && 'on')}" data-action="market" data-market="${m}" data-testid="market-${m}">${MARKETS[m].flag} ${esc(MARKETS[m].shortName)}</button>`).join('')}
      </div>
      ${searchBox(model, ui)}
      <div class="clocks">${clocks(model)}</div>
      <button class="icon-button" data-action="learn" title="Learn the basics" data-testid="learn-button">?</button>
      <button class="icon-button" data-action="settings" title="Settings" data-testid="settings-button">⚙</button>
    </header>
    <div class="body">
      <nav class="sidebar">
        ${[['watchlist', 'Watchlist', '★'], ['markets', 'Markets', '▦'], ['orders', 'Orders', '☰'], ['portfolio', 'Portfolio', '◑']].map(([id, label, icon]) => `
          <button class="${cls('tab', ui.tab === id && 'on')}" data-action="tab" data-tab="${id}" data-testid="tab-${id}">
            <span class="tab-icon">${icon}</span><span>${label}</span>${id === 'orders' && !live && openCount ? `<span class="count">${openCount}</span>` : ''}
          </button>`).join('')}
        <div class="sidebar-foot">
          <div class="mode-pill ${live ? 'live' : 'paper'}" data-testid="mode-pill">${live ? 'LIVE' : 'PAPER'}</div>
          <div class="muted small">${live ? 'Real orders' : 'Virtual money'}</div>
        </div>
      </nav>
      <main class="content" data-testid="content">${page(model, ui)}</main>
    </div>
    ${model.toast ? `<div class="${cls('toast', model.toast.isError && 'error')}" data-testid="toast" data-key="toast-${model.toast.id}">${esc(model.toast.text)}</div>` : ''}
    ${ui.modal ? `<div class="modal-layer" data-testid="modal-layer"><div class="modal-backdrop" data-action="backdrop"></div>${modal(model, ui)}</div>` : ''}
  </div>`;
}

function clocks(model) {
  return ['nse', 'usEquity', 'cmeGlobex'].map((id) => {
    const s = marketStatus(id, model.now);
    const name = { nse: 'NSE', usEquity: 'US', cmeGlobex: 'CME' }[id];
    return `<span class="clock" title="${esc(SCHEDULES[id].hoursDescription)}"><span class="dot ${s.isOpen ? 'open' : 'closed'}"></span>${name} ${s.isOpen ? 'open' : 'closed'}</span>`;
  }).join('');
}

function searchBox(model, ui) {
  const results = ui.search.trim() ? searchResults(model, ui) : [];
  return `
  <div class="search">
    <input type="search" placeholder="Search ${esc(MARKETS[model.market].displayName)}: symbol or name (e.g. ${model.market === 'IN' ? 'RELIANCE, NIFTY' : 'AAPL, ES'})" value="${esc(ui.search)}" data-model="search" data-testid="search" autocomplete="off" spellcheck="false">
    ${ui.search.trim() ? `<div class="search-results" data-testid="search-results">
      ${ui.searchBusy ? '<div class="muted pad">Searching your broker…</div>' : ''}
      ${results.length ? results.slice(0, 30).map((i) => {
    const q = model.quote(i);
    return `<div class="result" data-key="sr-${esc(i.id)}">
          <button class="result-main" data-action="open" data-id="${esc(i.id)}" data-testid="search-result-${esc(i.id)}">
            <span class="sym">${esc(displayName(i))}</span>
            <span class="muted">${esc(i.name)} · ${esc(KIND_LABELS[i.kind])} · ${esc(exchangeName(i.exchange))}</span>
            <span class="num">${q ? px(i, q.last) : ''}</span>
          </button>
          <button class="small-button" data-action="watch" data-id="${esc(i.id)}" title="${model.isWatched(i) ? 'Remove from watchlist' : 'Add to watchlist'}">${model.isWatched(i) ? '★' : '☆'}</button>
        </div>`;
  }).join('') : (ui.searchBusy ? '' : `<div class="muted pad">No matches${model.mode === 'live' && !model.live.isConnected(model.market) ? ' (connect a broker for live search)' : ''}.</div>`)}
    </div>` : ''}
  </div>`;
}

function searchResults(model, ui) {
  if (model.mode === 'live') return ui.liveResults ?? [];
  return model.catalog.search(ui.search, model.market);
}

// ---------------------------------------------------------------- pages

function page(model, ui) {
  const stack = ui.stacks[ui.tab];
  const top = stack.at(-1);
  if (top) return instrumentPage(model, ui, top);
  switch (ui.tab) {
    case 'markets': return marketsPage(model, ui);
    case 'orders': return model.mode === 'live' ? liveOrdersPage(model, ui) : ordersPage(model, ui);
    case 'portfolio': return model.mode === 'live' ? livePortfolioPage(model, ui) : portfolioPage(model, ui);
    default: return watchlistPage(model, ui);
  }
}

function liveNotice(model) {
  if (model.mode !== 'live') return '';
  const c = model.live.connections[model.market];
  if (c.state === 'connected') return '';
  const text = c.state === 'connecting' ? 'Connecting to your broker…'
    : c.state === 'failed' ? `Broker connection failed: ${c.message}`
      : `No broker connected for ${MARKETS[model.market].displayName}. Prices show NO DATA and orders are disabled.`;
  return `<div class="notice live-notice" data-testid="live-notice">${esc(text)} <button class="link" data-action="settings">Connect broker</button></div>`;
}

function quoteRow(model, i, { removable = false, index = 0, count = 0 } = {}) {
  const q = model.quote(i);
  const ch = changeOf(q);
  return `
  <div class="row" data-key="row-${esc(i.id)}" data-testid="row-${esc(i.id)}">
    <button class="row-main" data-action="open" data-id="${esc(i.id)}">
      <span class="row-title"><span class="sym">${esc(displayName(i))}</span><span class="muted">${esc(i.name)}</span></span>
      <span class="row-sub">${statusLine(model, i)}</span>
    </button>
    <span class="row-quote">
      <span class="num big">${q ? px(i, q.last) : '—'}</span>
      <span class="num ${dir(ch?.abs)}">${ch ? `${ch.abs >= 0 ? '+' : ''}${px(i, ch.abs)} (${Format.percent(ch.pct)})` : ''}</span>
      <span>${sourceBadge(q, model)}</span>
    </span>
    ${removable ? `<span class="row-tools">
      <button class="small-button" data-action="moveWatch" data-id="${esc(i.id)}" data-delta="-1" title="Move up" ${index === 0 ? 'disabled' : ''}>↑</button>
      <button class="small-button" data-action="moveWatch" data-id="${esc(i.id)}" data-delta="1" title="Move down" ${index === count - 1 ? 'disabled' : ''}>↓</button>
      <button class="small-button" data-action="watch" data-id="${esc(i.id)}" title="Remove from watchlist" data-testid="unwatch-${esc(i.id)}">✕</button>
    </span>` : ''}
  </div>`;
}

function watchlistPage(model, ui) {
  const items = model.watchlist.filter((w) => w.instrument.market === model.market);
  return `
  <div class="page">
    <div class="page-head"><h1>Watchlist</h1><span class="muted">${esc(MARKETS[model.market].flag)} ${esc(MARKETS[model.market].displayName)} · ${items.length} instruments</span></div>
    ${liveNotice(model)}
    ${model.mode === 'paper' && !model.settings.hideIntro ? `<div class="notice intro">
      <div><strong>Practice first.</strong> Paper mode uses virtual money (₹10,00,000 and $100,000) and simulated prices that move randomly: they are <strong>not predictions</strong>. Use it to learn how orders, lots, margin and P&amp;L work.</div>
      <div class="notice-actions"><button class="button" data-action="learn">Learn the basics</button><button class="link" data-action="hideIntro">Hide</button></div>
    </div>` : ''}
    <div class="list">
      ${items.length ? items.map((w, k) => quoteRow(model, w.instrument, { removable: true, index: k, count: items.length })).join('')
    : '<div class="empty">Your watchlist is empty. Use the search box above to add instruments.</div>'}
    </div>
  </div>`;
}

function marketsPage(model, ui) {
  const m = model.market;
  const underlyings = model.catalog.underlyingsIn(m);
  const group = (title, list) => (list.length ? `<h2>${esc(title)}</h2><div class="list">${list.map((i) => quoteRow(model, i)).join('')}</div>` : '');
  let futuresHTML = '';
  if (model.mode === 'paper') {
    const futures = model.catalog.futuresIn(m);
    const products = [...new Set(futures.map((f) => f.productCode))];
    futuresHTML = `<h2>Futures by expiry</h2><div class="list">${products.map((p) => {
      const list = futures.filter((f) => f.productCode === p);
      return `<div class="product" data-key="prod-${esc(p)}"><div class="product-head"><span class="sym">${esc(p)}</span><span class="muted">${esc(list[0].name.replace(/ [A-Z][a-z]{2} \d{4}$/, ''))} · ${esc(sizeDescription(list[0]))}</span></div>
        ${list.map((f) => futureRow(model, f)).join('')}</div>`;
    }).join('')}</div>`;
  } else {
    futuresHTML = '<div class="notice">Futures and option chains come from your broker: open an index or stock to see its contracts.</div>';
  }
  return `
  <div class="page">
    <div class="page-head"><h1>Markets</h1><span class="muted">${esc(MARKETS[m].flag)} ${esc(MARKETS[m].displayName)}</span></div>
    ${liveNotice(model)}
    ${group('Indices', underlyings.filter((i) => i.kind === 'index'))}
    ${group(m === 'IN' ? 'Stocks' : 'Stocks & ETFs', underlyings.filter((i) => i.kind === 'stock' || i.kind === 'etf'))}
    ${futuresHTML}
  </div>`;
}

function futureRow(model, f) {
  const q = model.quote(f);
  const ch = changeOf(q);
  return `<button class="future-row" data-key="fut-${esc(f.id)}" data-action="open" data-id="${esc(f.id)}" data-testid="future-${esc(f.id)}">
    <span class="sym">${esc(displayName(f))}</span>
    <span class="muted">Expires ${f.expiry !== undefined ? esc(Format.weekdayDay(f.expiry, timeZoneOf(f))) : '—'}</span>
    <span class="muted">${esc(quantityDescription(f, 1))}</span>
    <span class="num">${q ? px(f, q.last) : '—'}</span>
    <span class="num ${dir(ch?.abs)}">${ch ? Format.percent(ch.pct) : ''}</span>
  </button>`;
}

// ---------------------------------------------------------------- instrument

function chart(points, i) {
  if (!points || points.length < 2) return '<div class="chart empty-chart muted">Waiting for prices…</div>';
  const step = Math.max(1, Math.floor(points.length / 300));
  const pts = points.filter((_, k) => k % step === 0 || k === points.length - 1);
  const prices = pts.map((p) => p.price);
  const min = Math.min(...prices), max = Math.max(...prices);
  const span = max - min || max * 0.001 || 1;
  const t0 = pts[0].time, t1 = pts.at(-1).time || t0 + 1;
  const W = 800, H = 220;
  const xy = pts.map((p) => [((p.time - t0) / Math.max(1, t1 - t0)) * W, H - ((p.price - min) / span) * (H - 16) - 8]);
  const d = xy.map(([x, y], k) => `${k ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const up = prices.at(-1) >= prices[0];
  const tz = timeZoneOf(i);
  return `<div class="chart" data-testid="chart">
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Price chart">
      <path d="${d} L${W},${H} L0,${H} Z" class="area ${up ? 'up' : 'down'}"></path>
      <path d="${d}" class="line ${up ? 'up' : 'down'}" vector-effect="non-scaling-stroke"></path>
    </svg>
    <div class="chart-labels"><span>High ${px(i, max)}</span><span>Low ${px(i, min)}</span></div>
    <div class="chart-times muted small"><span>${esc(Format.time(t0, tz))}</span><span>${esc(Format.time(t1, tz))}</span></div>
  </div>`;
}

function tradeAvailability(model, i) {
  if (!isTradable(i)) return { ok: false, reason: 'Indices are quoted only: trade their futures or options.' };
  if (isExpired(i, model.now)) return { ok: false, reason: 'This contract has expired.' };
  if (model.mode === 'live') {
    const caps = model.live.capabilities(i.market);
    if (!caps) return { ok: false, reason: `Connect a broker for ${MARKETS[i.market].displayName} to trade live.` };
    if (!supportsInstrument(caps, i)) return { ok: false, reason: `Your ${brokerInfo(caps.broker)?.name ?? 'broker'} account doesn't allow ${KIND_LABELS[i.kind].toLowerCase()}s on ${exchangeName(i.exchange)}.` };
    if (!caps.orderTypes.length) return { ok: false, reason: 'Your account has no order types enabled.' };
  }
  return { ok: true };
}

function instrumentPage(model, ui, pageState) {
  const i = model.instrument(pageState.id);
  if (!i) return '<div class="page"><div class="empty">Instrument not found.</div></div>';
  const q = model.quote(i);
  const ch = changeOf(q);
  const tz = timeZoneOf(i);
  const back = { watchlist: 'Watchlist', markets: 'Markets', orders: 'Orders', portfolio: 'Portfolio' }[ui.tab];
  const trade = tradeAvailability(model, i);
  const position = model.mode === 'paper' ? model.engine.position(i.id) : null;
  const underlying = i.underlyingID ? model.instrument(i.underlyingID) : null;
  const uq = underlying ? model.quote(underlying) : null;
  return `
  <div class="page instrument" data-key="inst-${esc(i.id)}">
    <button class="back" data-action="back" data-testid="back-button">‹ ${esc(back)}</button>
    ${liveNotice(model)}
    <div class="inst-head">
      <div>
        <h1 data-testid="instrument-title">${esc(displayName(i))}</h1>
        <div class="muted">${esc(i.name)} · ${esc(KIND_LABELS[i.kind])}</div>
        <div>${statusLine(model, i)}</div>
      </div>
      <button class="star ${model.isWatched(i) ? 'on' : ''}" data-action="watch" data-id="${esc(i.id)}" data-testid="watch-toggle" title="${model.isWatched(i) ? 'Remove from watchlist' : 'Add to watchlist'}">${model.isWatched(i) ? '★ Watching' : '☆ Watch'}</button>
    </div>
    <div class="price-panel">
      <div class="price-block">
        <div class="num huge" data-testid="last-price">${q ? px(i, q.last) : '—'}</div>
        <div class="num ${dir(ch?.abs)}">${ch ? `${ch.abs >= 0 ? '+' : ''}${px(i, ch.abs)} (${Format.percent(ch.pct)}) today` : ''}</div>
        <div class="src-line">${sourceBadge(q, model)} ${q ? `<span class="muted small">${esc(Format.timestamp(q.timestamp, tz))}</span>` : ''}</div>
        ${q && i.kind !== 'index' ? `<div class="bidask"><span>Bid <b class="num">${px(i, q.bid)}</b></span><span>Ask <b class="num">${px(i, q.ask)}</b></span><span class="muted">Spread ${px(i, q.ask - q.bid)}</span></div>` : ''}
        ${underlying ? `<div class="muted small">Underlying ${esc(underlying.name)}: <span class="num">${uq ? px(underlying, uq.last) : '—'}</span></div>` : ''}
      </div>
      <div class="trade-buttons">
        <button class="button buy" data-action="ticket" data-id="${esc(i.id)}" data-side="buy" data-testid="buy-button" ${trade.ok ? '' : 'disabled'}>Buy</button>
        <button class="button sell" data-action="ticket" data-id="${esc(i.id)}" data-side="sell" data-testid="sell-button" ${trade.ok ? '' : 'disabled'}>Sell</button>
        ${trade.ok ? '' : `<div class="muted small trade-note" data-testid="trade-note">${esc(trade.reason)}</div>`}
      </div>
    </div>
    ${chart(model.history(i), i)}
    ${position ? positionCard(model, position) : ''}
    ${model.mode === 'paper' ? practiceCard(model, i) : ''}
    <section class="card"><h2>Contract</h2><ul class="facts">${contractDescription(i).split(' · ').map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
      ${isDerivative(i) ? `<div class="muted small">Value = price × ${esc(quantityUnit(i, 2))} × ${unitsPerContract(i) === 1 ? '1' : Format.integer(unitsPerContract(i))} (${esc(sizeDescription(i))}).</div>` : ''}
    </section>
    ${futuresSection(model, ui, i)}
    ${chainSection(model, ui, i)}
  </div>`;
}

function positionCard(model, p) {
  const i = p.instrument;
  const q = model.quote(i);
  const mark = q?.last ?? p.averagePrice;
  const pnl = unrealizedPnL(p, mark);
  const cur = currencyOf(i);
  return `<section class="card" data-testid="position-card"><h2>Your position</h2>
    <div class="kv-grid">
      <div><span class="muted">Quantity</span><b>${p.quantity > 0 ? 'Long' : 'Short'} ${esc(quantityDescription(i, Math.abs(p.quantity)))}</b></div>
      <div><span class="muted">Average price</span><b class="num">${px(i, p.averagePrice)}</b></div>
      <div><span class="muted">Unrealised P&amp;L</span><b class="num ${dir(pnl)}">${esc(Format.signedMoney(pnl, cur))}</b></div>
      <div><span class="muted">Margin blocked</span><b class="num">${esc(Format.money(model.engine.marginFor(p, model.prices), cur))}</b></div>
    </div>
    <button class="button" data-action="closePosition" data-id="${esc(i.id)}" data-testid="close-position">Close position</button>
  </section>`;
}

function practiceCard(model, i) {
  const u = model.instrument(model.simulator.underlyingIDFor(i));
  return `<section class="card practice"><h2>Practice controls</h2>
    <div class="muted small">Moves the simulated price of ${esc(u?.name ?? i.name)} so you can watch a limit order fill. Paper mode only.</div>
    <div class="button-row">
      ${[-1, -0.2, 0.2, 1].map((p) => `<button class="button ghost" data-action="nudge" data-id="${esc(i.id)}" data-percent="${p}" data-testid="nudge-${p}">${p > 0 ? '+' : ''}${p}%</button>`).join('')}
    </div></section>`;
}

function futuresSection(model, ui, i) {
  if (isDerivative(i)) return '';
  if (model.mode === 'paper') {
    const list = model.catalog.futuresFor(i.id);
    if (!list.length) return '';
    return `<section class="card" data-testid="futures-section"><h2>Futures by expiry</h2>${list.map((f) => futureRow(model, f)).join('')}</section>`;
  }
  const caps = model.live.capabilities(i.market);
  if (!caps || !caps.instrumentKinds.includes('future')) return '';
  const entry = ui.liveFutures.get(i.id);
  return `<section class="card"><h2>Futures by expiry</h2>${!entry || entry.loading ? '<div class="muted">Loading from your broker…</div>'
    : entry.list.length ? entry.list.map((f) => futureRow(model, f)).join('') : '<div class="muted">No futures listed by your broker.</div>'}</section>`;
}

function chainSection(model, ui, i) {
  if (isDerivative(i)) return '';
  let expiries, rows, selected;
  const sel = ui.chainExpiry.get(i.id) ?? 0;
  if (model.mode === 'paper') {
    if (!model.catalog.hasOptions(i.id)) return '';
    const list = model.optionExpiries(i);
    if (!list.length) return '';
    selected = Math.min(sel, list.length - 1);
    expiries = list.map((e) => ({ date: e.date, isMonthly: e.isMonthly }));
    rows = model.optionChain(i, list[selected]);
  } else {
    const caps = model.live.capabilities(i.market);
    if (!caps || !caps.instrumentKinds.includes('option')) return '';
    const chain = ui.liveChains.get(i.id);
    if (!chain || chain.loading) return '<section class="card"><h2>Option chain</h2><div class="muted">Loading from your broker…</div></section>';
    if (!chain.rows || !chain.rows.length) return '<section class="card"><h2>Option chain</h2><div class="muted">Your broker lists no options for this instrument.</div></section>';
    expiries = chain.expiries.map((d) => ({ date: d, isMonthly: null }));
    selected = Math.max(0, chain.expiries.indexOf(chain.expiry));
    rows = chain.rows;
  }
  const uq = model.quote(i);
  const spot = uq?.last ?? 0;
  const tz = timeZoneOf(i);
  const cell = (opt, testid) => {
    const q = model.quote(opt);
    return `<td><button class="chain-cell" data-action="ticket" data-id="${esc(opt.id)}" data-side="buy" data-testid="${testid}" title="${esc(displayName(opt))}">
      <span class="num">${q ? px(opt, q.last) : '—'}</span><span class="muted small num">${q ? `${px(opt, q.bid)} / ${px(opt, q.ask)}` : ''}</span></button></td>`;
  };
  return `<section class="card" data-testid="chain-section"><h2>Option chain</h2>
    <div class="chips">${expiries.map((e, k) => `<button class="${cls('chip', k === selected && 'on')}" data-action="chainExpiry" data-id="${esc(i.id)}" data-index="${k}" data-date="${e.date}" data-testid="expiry-${k}">${esc(Format.day(e.date, tz))}${e.isMonthly === true ? ' · M' : e.isMonthly === false ? ' · W' : ''}</button>`).join('')}</div>
    <div class="muted small">M = monthly, W = weekly/short-dated. Calls on the left, puts on the right. Shaded rows are in the money. Click a price to open an order ticket for that contract. ${rows[0] ? esc(sizeDescription(rows[0].call)) : ''}</div>
    <table class="chain">
      <thead><tr><th>Call: last<br><span class="muted small">bid / ask</span></th><th>Strike</th><th>Put: last<br><span class="muted small">bid / ask</span></th></tr></thead>
      <tbody>${rows.map((r) => `<tr data-key="k-${r.strike}" class="${cls(spot && r.strike < spot && 'itm-call', spot && r.strike > spot && 'itm-put')}">
        ${cell(r.call, `chain-call-${r.strike}`)}<td class="strike num">${esc(Format.strike(r.strike))}</td>${cell(r.put, `chain-put-${r.strike}`)}</tr>`).join('')}</tbody>
    </table></section>`;
}

// ---------------------------------------------------------------- orders & portfolio

function orderLine(model, o, withCancel) {
  const i = o.instrument;
  const tz = timeZoneOf(i);
  const typeText = o.type === 'limit' ? `Limit ${px(i, o.limitPrice)}` : 'Market';
  return `<tr data-key="o-${esc(o.id)}" data-testid="order-${esc(o.clientOrderID)}">
    <td class="muted small">${esc(Format.timestamp(o.createdAt, tz))}</td>
    <td>${esc(MARKETS[i.market].flag)} <button class="link" data-action="open" data-id="${esc(i.id)}">${esc(displayName(i))}</button></td>
    <td class="${o.side === 'buy' ? 'up' : 'down'}">${o.side.toUpperCase()}</td>
    <td>${esc(quantityDescription(i, o.quantity))}</td>
    <td class="num">${esc(typeText)}</td>
    <td><span class="status s-${o.status}" data-testid="order-status-${esc(o.clientOrderID)}">${esc({ pending: 'Open', filled: 'Filled', cancelled: 'Cancelled', rejected: 'Rejected', expired: 'Expired' }[o.status])}</span>
      ${o.fillPrice !== null && o.fillPrice !== undefined ? `<span class="num">@ ${px(i, o.fillPrice)}</span>` : ''}
      ${o.statusMessage ? `<div class="muted small">${esc(o.statusMessage)}</div>` : ''}</td>
    <td class="num">${o.status === 'pending' ? esc(Format.money(o.reservedFunds, currencyOf(i))) : ''}</td>
    <td>${withCancel ? `<button class="small-button" data-action="cancelOrder" data-id="${esc(o.id)}" data-testid="cancel-${esc(o.clientOrderID)}">Cancel</button>` : ''}</td>
  </tr>`;
}

function ordersPage(model, ui) {
  const open = model.engine.openOrders.slice().reverse();
  const done = model.engine.state.orders.filter((o) => o.status !== 'pending').slice().reverse().slice(0, 200);
  const trades = model.engine.state.trades.slice().reverse().slice(0, 200);
  const head = '<thead><tr><th>Time</th><th>Instrument</th><th>Side</th><th>Quantity</th><th>Type</th><th>Status</th><th>Held</th><th></th></tr></thead>';
  return `<div class="page"><div class="page-head"><h1>Orders</h1><span class="muted">Paper orders in both markets</span></div>
    <section class="card"><h2>Open (${open.length})</h2>
      ${open.length ? `<table class="grid">${head}<tbody>${open.map((o) => orderLine(model, o, true)).join('')}</tbody></table>`
    : '<div class="muted">No open orders. A limit order waits here until the price reaches your limit.</div>'}</section>
    <section class="card"><h2>History</h2>
      ${done.length ? `<table class="grid">${head}<tbody>${done.map((o) => orderLine(model, o, false)).join('')}</tbody></table>` : '<div class="muted">No orders yet.</div>'}</section>
    <section class="card"><h2>Executions</h2>
      ${trades.length ? `<table class="grid"><thead><tr><th>Time</th><th>Instrument</th><th>Side</th><th>Quantity</th><th>Price</th><th>Value</th><th>Realised P&amp;L</th></tr></thead><tbody>
        ${trades.map((t) => {
    const i = t.instrument;
    const cur = currencyOf(i);
    return `<tr data-key="t-${esc(t.id)}"><td class="muted small">${esc(Format.timestamp(t.timestamp, timeZoneOf(i)))}</td><td>${esc(MARKETS[i.market].flag)} ${esc(displayName(i))}${t.isExpirySettlement ? ' <span class="badge">EXPIRY</span>' : ''}</td>
            <td class="${t.side === 'buy' ? 'up' : 'down'}">${t.side.toUpperCase()}</td><td>${esc(quantityDescription(i, t.quantity))}</td>
            <td class="num">${px(i, t.price)}</td><td class="num">${esc(Format.money(t.price * t.quantity * unitsPerContract(i), cur))}</td>
            <td class="num ${dir(t.realizedPnL)}">${t.realizedPnL ? esc(Format.signedMoney(t.realizedPnL, cur)) : ''}</td></tr>`;
  }).join('')}</tbody></table>` : '<div class="muted">No executions yet.</div>'}</section>
  </div>`;
}

function portfolioPage(model, ui) {
  const cur = MARKETS[model.market].currency;
  const s = model.summary(cur);
  const positions = model.engine.state.positions.filter((p) => currencyOf(p.instrument) === cur);
  const kv = (label, value, testid, klass = '') => `<div><span class="muted">${label}</span><b class="num ${klass}" ${testid ? `data-testid="${testid}"` : ''}>${esc(value)}</b></div>`;
  return `<div class="page"><div class="page-head"><h1>Portfolio</h1><span class="muted">${esc(MARKETS[model.market].flag)} ${esc(cur)} paper account</span></div>
    <section class="card summary">
      <div class="equity"><span class="muted">Equity (cash + holdings + open futures P&amp;L)</span>
        <div class="num huge" data-testid="equity">${esc(Format.money(s.equity, cur))}</div>
        <div class="num ${dir(s.totalPnL)}" data-testid="total-pnl">${esc(Format.signedMoney(s.totalPnL, cur))} since start (${esc(Format.money(s.startingBalance, cur))})</div></div>
      <div class="kv-grid">
        ${kv('Cash', Format.money(s.cash, cur), 'cash')}
        ${kv('Margin blocked', Format.money(s.blockedMargin, cur), 'margin')}
        ${kv('Held for open orders', Format.money(s.reservedForOrders, cur), 'reserved')}
        ${kv('Available to trade', Format.money(s.available, cur), 'available')}
        ${kv('Unrealised P&amp;L', Format.signedMoney(s.unrealizedPnL, cur), 'unrealized', dir(s.unrealizedPnL))}
        ${kv('Realised P&amp;L', Format.signedMoney(s.realizedPnL, cur), 'realized', dir(s.realizedPnL))}
      </div>
      <div class="muted small">Paper accounts ignore brokerage, taxes and exchange fees. Real trades pay them on every order.</div>
    </section>
    <section class="card"><h2>Positions (${positions.length})</h2>
      ${positions.length ? `<table class="grid"><thead><tr><th>Instrument</th><th>Quantity</th><th>Avg price</th><th>Last</th><th>Unrealised P&amp;L</th><th>Value / margin</th><th></th></tr></thead><tbody>
      ${positions.map((p) => {
    const i = p.instrument;
    const q = model.quote(i);
    const mark = q?.last ?? p.averagePrice;
    const pnl = unrealizedPnL(p, mark);
    const valueText = i.kind === 'future' || (i.kind === 'option' && p.quantity < 0)
      ? `Margin ${Format.money(model.engine.marginFor(p, model.prices), cur)}` : Format.money(marketValue(p, mark), cur);
    return `<tr data-key="p-${esc(i.id)}" data-testid="position-${esc(i.id)}">
          <td><button class="link" data-action="open" data-id="${esc(i.id)}">${esc(displayName(i))}</button><div class="muted small">${esc(KIND_LABELS[i.kind])} · ${esc(exchangeName(i.exchange))}</div></td>
          <td class="${p.quantity > 0 ? 'up' : 'down'}">${p.quantity > 0 ? 'Long' : 'Short'} ${esc(quantityDescription(i, Math.abs(p.quantity)))}</td>
          <td class="num">${px(i, p.averagePrice)}</td><td class="num">${px(i, mark)}</td>
          <td class="num ${dir(pnl)}">${esc(Format.signedMoney(pnl, cur))}</td><td class="num">${esc(valueText)}</td>
          <td><button class="small-button" data-action="closePosition" data-id="${esc(i.id)}">Close</button></td></tr>`;
  }).join('')}</tbody></table>` : '<div class="muted">No positions. Buy something from the Watchlist or Markets.</div>'}
    </section></div>`;
}

const LIVE_STATE_LABELS = { accepted: 'Accepted', open: 'Open', partiallyFilled: 'Partly filled', filled: 'Filled', cancelled: 'Cancelled', rejected: 'Rejected', expired: 'Expired', unknown: 'Unknown' };

function liveOrdersPage(model, ui) {
  const orders = model.live.orders;
  return `<div class="page"><div class="page-head"><h1>Live orders</h1><span class="muted">Sent from this computer in this session</span>
      <button class="button ghost" data-action="refreshLiveOrders">Refresh from broker</button></div>
    ${liveNotice(model)}
    <section class="card">${orders.length ? `<table class="grid"><thead><tr><th>Sent</th><th>Instrument</th><th>Side</th><th>Quantity</th><th>Type</th><th>Status</th><th>Order ID</th><th></th></tr></thead><tbody>
      ${orders.map((o) => {
    const r = o.request;
    const i = r.instrument;
    const c = model.live.coordinators.get(o.clientOrderID);
    const phase = c?.phase.name;
    const statusText = o.status ? `${LIVE_STATE_LABELS[o.status.state] ?? o.status.state}${o.status.filledQuantity ? ` · ${o.status.filledQuantity} filled` : ''}`
      : phase === 'reconciling' ? 'Checking with broker…' : phase === 'safeToRetry' ? 'Not placed (broker confirmed)' : phase === 'rejected' ? 'Rejected' : 'Outcome unknown';
    return `<tr data-key="lo-${esc(o.clientOrderID)}" data-testid="live-order-${esc(o.clientOrderID)}">
          <td class="muted small">${esc(Format.timestamp(o.submittedAt, timeZoneOf(i)))}</td><td>${esc(MARKETS[i.market].flag)} ${esc(displayName(i))}</td>
          <td class="${r.side === 'buy' ? 'up' : 'down'}">${r.side.toUpperCase()}</td><td>${esc(quantityDescription(i, r.quantity))}</td>
          <td class="num">${r.type === 'limit' ? `Limit ${px(i, r.limitPrice)}` : 'Market'}</td>
          <td data-testid="live-status-${esc(o.clientOrderID)}">${esc(statusText)}${o.status?.message ? `<div class="muted small">${esc(o.status.message)}</div>` : ''}</td>
          <td class="muted small">${esc(o.status?.brokerOrderID ?? '')}<div>${esc(o.clientOrderID)}</div></td>
          <td>${!o.status && phase === 'outcomeUnknown' ? `<button class="small-button" data-action="reconcile" data-id="${esc(o.clientOrderID)}">Check with broker</button>` : ''}
              ${o.status && !['filled', 'cancelled', 'rejected', 'expired'].includes(o.status.state) ? `<button class="small-button" data-action="cancelLive" data-id="${esc(o.clientOrderID)}">Cancel</button>` : ''}</td></tr>`;
  }).join('')}</tbody></table>` : '<div class="muted">No live orders sent from this computer yet. Your broker\'s own app shows your full order book.</div>'}</section></div>`;
}

function livePortfolioPage(model, ui) {
  const m = model.market;
  const a = model.live.accounts[m];
  const cur = MARKETS[m].currency;
  const money = (v) => (v === null || v === undefined ? '—' : Format.money(Number(v), a?.currency ?? cur));
  return `<div class="page"><div class="page-head"><h1>Live portfolio</h1><span class="muted">${esc(MARKETS[m].flag)} From your broker</span>
      <button class="button ghost" data-action="refreshAccount">Refresh</button></div>
    ${liveNotice(model)}
    ${a ? `<section class="card summary"><div class="kv-grid">
        <div><span class="muted">Equity</span><b class="num">${esc(money(a.equity))}</b></div>
        <div><span class="muted">Cash</span><b class="num">${esc(money(a.cash))}</b></div>
        <div><span class="muted">Buying power / available</span><b class="num">${esc(money(a.buyingPower))}</b></div>
        <div><span class="muted">As of</span><b>${esc(a.asOf ? new Date(a.asOf).toLocaleString() : '—')}</b></div></div></section>
      <section class="card"><h2>Positions (${a.positions?.length ?? 0})</h2>${a.positions?.length ? `<table class="grid"><thead><tr><th>Symbol</th><th>Quantity</th><th>Avg price</th><th>Last</th><th>Unrealised P&amp;L</th></tr></thead><tbody>
        ${a.positions.map((p) => `<tr data-key="lp-${esc(p.exchange)}-${esc(p.symbol)}"><td>${esc(p.exchange)}:${esc(p.symbol)}</td><td class="num">${esc(p.quantity)}</td><td class="num">${esc(Format.price(Number(p.averagePrice)))}</td>
          <td class="num">${p.lastPrice !== null && p.lastPrice !== undefined ? esc(Format.price(Number(p.lastPrice))) : '—'}</td><td class="num ${dir(Number(p.unrealizedPnL))}">${p.unrealizedPnL !== null && p.unrealizedPnL !== undefined ? esc(Format.signedMoney(Number(p.unrealizedPnL), a.currency ?? cur)) : '—'}</td></tr>`).join('')}
        </tbody></table>` : '<div class="muted">No open positions at your broker.</div>'}</section>`
    : `<section class="card"><div class="muted">${model.live.isConnected(m) ? 'Loading your account…' : 'Connect a broker to see your real account.'}</div></section>`}
  </div>`;
}

// ---------------------------------------------------------------- modals

function modal(model, ui) {
  const m = ui.modal;
  switch (m.type) {
    case 'ticket': return ticketModal(model, ui, m);
    case 'review': return model.mode === 'live' || m.live ? liveReviewModal(model, ui, m) : paperReviewModal(model, ui, m);
    case 'settings': return settingsModal(model, ui, m);
    case 'confirm': return `<div class="modal small-modal" role="dialog" data-testid="confirm-dialog"><h2>${esc(m.title)}</h2><p>${esc(m.message)}</p>
      <div class="modal-actions"><button class="button ghost" data-action="closeModal">Cancel</button>
      <button class="button ${m.danger ? 'danger' : 'primary'}" data-action="confirm" data-testid="confirm-button">${esc(m.confirmLabel)}</button></div></div>`;
    case 'learn': return learnModal();
    default: return '';
  }
}

function ticketModal(model, ui, t) {
  const i = model.instrument(t.instrumentId);
  const q = model.quote(i);
  const live = model.mode === 'live';
  const caps = live ? model.live.capabilities(i.market) : null;
  const types = ['market', 'limit'].filter((type) => !live || supportsOrderType(caps, type));
  const qty = Number(t.quantity);
  const unit = quantityUnit(i, 2);
  let estimate = '';
  if (q && Number.isInteger(qty) && qty > 0) {
    const p = t.orderType === 'limit' && Number(t.limit) > 0 ? Number(t.limit) : (t.side === 'buy' ? q.ask : q.bid);
    estimate = Format.money(p * qty * unitsPerContract(i), currencyOf(i));
  }
  return `<div class="modal ticket-modal" role="dialog" data-testid="ticket">
    <div class="modal-head"><h2>${t.side === 'buy' ? 'Buy' : 'Sell'} ${esc(displayName(i))}</h2><button class="icon-button" data-action="closeModal" title="Close">✕</button></div>
    <div class="mode-strip ${live ? 'live' : 'paper'}">${live ? 'LIVE order · real money' : 'PAPER order · virtual money'}</div>
    <div class="muted small contract-line">${esc(contractDescription(i))}</div>
    <div class="quote-line">${q ? `Bid <b class="num">${px(i, q.bid)}</b> · Ask <b class="num">${px(i, q.ask)}</b> · Last <b class="num">${px(i, q.last)}</b>` : 'No price'} ${sourceBadge(q, model)}</div>
    <div class="form">
      <label>Side</label>
      <div class="segmented"><button class="${cls(t.side === 'buy' && 'on buy')}" data-action="ticketSide" data-side="buy" data-testid="ticket-side-buy">Buy</button><button class="${cls(t.side === 'sell' && 'on sell')}" data-action="ticketSide" data-side="sell" data-testid="ticket-side-sell">Sell</button></div>
      <label>Order type</label>
      <div class="segmented">${types.map((type) => `<button class="${cls(t.orderType === type && 'on')}" data-action="ticketType" data-type="${type}" data-testid="ticket-type-${type}">${type === 'market' ? 'Market' : 'Limit'}</button>`).join('')}</div>
      <div class="hint muted small">${t.orderType === 'market' ? `Fills now at the ${t.side === 'buy' ? 'ask' : 'bid'}. The price isn't guaranteed.` : `Fills only at your limit or better: a buy at or below it, a sell at or above it.`}</div>
      <label for="ticket-qty">Quantity (${esc(unit)})</label>
      <div class="qty"><button class="small-button" data-action="qtyStep" data-delta="-1">−</button>
        <input id="ticket-qty" inputmode="numeric" value="${esc(t.quantity)}" data-model="ticket.quantity" data-testid="ticket-qty">
        <button class="small-button" data-action="qtyStep" data-delta="1">+</button>
        <span class="muted">${Number.isInteger(qty) && qty > 0 ? esc(quantityDescription(i, qty)) : ''}</span></div>
      ${t.orderType === 'limit' ? `<label for="ticket-limit">Limit price (tick ${esc(Format.price(i.tickSize, i.tickSize))})</label>
        <div class="limit"><input id="ticket-limit" inputmode="decimal" value="${esc(t.limit)}" data-model="ticket.limit" data-testid="ticket-limit">
        <div class="chips">${[['bid-1', 'Bid −1%'], ['bid', 'Bid'], ['mid', 'Mid'], ['ask', 'Ask'], ['ask+1', 'Ask +1%']].map(([k, l]) => `<button class="chip" data-action="quickLimit" data-kind="${k}" data-testid="quick-${k}">${l}</button>`).join('')}</div></div>` : ''}
      <label>Estimated value</label><div class="num" data-testid="ticket-estimate">${esc(estimate || '—')}</div>
    </div>
    ${t.error ? `<div class="error-text" data-testid="ticket-error">${esc(t.error)}</div>` : ''}
    <div class="modal-actions"><button class="button ghost" data-action="closeModal">Cancel</button>
      <button class="button primary" data-action="review" data-testid="review-button">Review order</button></div>
  </div>`;
}

function reviewRows(i, request, extra) {
  const rows = [
    ['Contract', `<b>${esc(displayName(i))}</b><div class="muted small" data-testid="review-contract">${esc(contractDescription(i))}</div>`],
    ['Action', `<b class="${request.side === 'buy' ? 'up' : 'down'}" data-testid="review-quantity">${request.side.toUpperCase()} ${esc(quantityDescription(i, request.quantity))}</b>`],
    ['Contract size', esc(sizeDescription(i))],
    ['Order type', request.type === 'limit' ? `Limit at <b class="num">${esc(Format.price(request.limitPrice, i.tickSize))}</b> (or better)` : 'Market (fills at the current best price)'],
    ...extra,
  ];
  return `<table class="review">${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</table>`;
}

function paperReviewModal(model, ui, r) {
  const i = r.request.instrument;
  const cur = currencyOf(i);
  if (r.result) {
    const o = r.result.order;
    const text = r.result.error ? r.result.error
      : o.status === 'filled' ? `Filled: ${o.side.toUpperCase()} ${quantityDescription(i, o.quantity)} at ${Format.price(o.fillPrice, i.tickSize)}.`
        : o.status === 'pending' ? `Order placed. It waits under Orders → Open until the price reaches your limit.${o.statusMessage ? ` ${o.statusMessage}.` : ''}`
          : `${o.status === 'rejected' ? 'Rejected' : 'Order'}: ${o.statusMessage ?? o.status}`;
    return `<div class="modal small-modal" role="dialog" data-testid="result"><h2>${r.result.error ? 'Order not placed' : r.result.duplicate ? 'Already placed' : 'Paper order placed'}</h2>
      <p data-testid="result-message">${esc(text)}</p>
      <div class="modal-actions"><button class="button ghost" data-action="goOrders">View orders</button><button class="button primary" data-action="closeModal" data-testid="done-button">Done</button></div></div>`;
  }
  const p = model.preview(r.request);
  if (!p) return `<div class="modal small-modal"><p>No price available.</p><button class="button" data-action="closeModal">Close</button></div>`;
  const extra = [
    ['Estimated price', `<span class="num">${esc(Format.price(p.estimatedPrice, i.tickSize))}</span>`],
    ['Estimated value', `<b class="num" data-testid="review-value">${esc(Format.money(p.estimatedValue, cur))}</b><div class="muted small">price × ${esc(Format.integer(p.units))} units${i.multiplier !== 1 ? ` × multiplier ${esc(Format.strike(i.multiplier))}` : ''}</div>`],
  ];
  if (p.premium !== null) extra.push(['Premium', `<span class="num">${esc(Format.money(p.premium, cur))}</span>`]);
  extra.push([esc(REQUIREMENT_LABELS[p.requirement]), `<b class="num" data-testid="review-requirement">${esc(Format.money(p.requiredFunds, cur))}</b>`]);
  extra.push(['Available to trade', `<span class="num">${esc(Format.money(p.availableFunds, cur))}</span>`]);
  if (p.closingQuantity > 0) extra.push(['Closes / opens', `${esc(quantityDescription(i, p.closingQuantity))} closes your position · ${esc(quantityDescription(i, p.openingQuantity))} opens`]);
  return `<div class="modal review-modal" role="dialog" data-testid="review">
    <div class="modal-head"><h2>Review paper order</h2><button class="icon-button" data-action="closeModal" title="Close">✕</button></div>
    <div class="mode-strip paper">PAPER order · virtual money · nothing is sent to a broker</div>
    ${reviewRows(i, r.request, extra)}
    ${p.warnings.length ? `<ul class="warnings">${p.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    ${p.blockingReason ? `<div class="error-text" data-testid="review-blocking">${esc(p.blockingReason)}</div>` : ''}
    <div class="modal-actions"><button class="button ghost" data-action="editTicket" data-testid="edit-button">Edit</button>
      <button class="button primary" data-action="placePaper" data-testid="place-button" ${p.canSubmit ? '' : 'disabled'}>Place paper order</button></div>
  </div>`;
}

function liveReviewModal(model, ui, r) {
  const i = r.request.instrument;
  const cur = currencyOf(i);
  const c = model.live.coordinators.get(r.request.clientOrderID);
  const phase = c?.phase ?? { name: 'ready' };
  const e = r.estimate;
  const money = (v) => (v === null || v === undefined ? '—' : Format.money(Number(v), cur));
  const extra = [];
  if (!e) extra.push(['Broker estimate', '<span class="muted">Asking your broker…</span>']);
  else if (e.error) extra.push(['Broker estimate', `<span class="muted">Not available (${esc(e.error)})</span>`]);
  else {
    extra.push(['Estimated value', `<b class="num" data-testid="review-value">${esc(money(e.value))}</b>`]);
    if (e.premium !== null && e.premium !== undefined) extra.push(['Premium', esc(money(e.premium))]);
    extra.push([`Margin${e.source === 'broker' ? ' (from broker)' : ' (estimate)'}`, `<b class="num">${esc(money(e.margin))}</b>`]);
    if (e.charges !== null && e.charges !== undefined) extra.push(['Charges', esc(money(e.charges))]);
    if (e.availableFunds !== null && e.availableFunds !== undefined) extra.push(['Available funds', esc(money(e.availableFunds))]);
  }
  extra.push(['Client order ID', `<span class="mono small">${esc(r.request.clientOrderID)}</span><div class="muted small">Sent with the order so it can never be placed twice.</div>`]);
  const busy = phase.name === 'submitting' || phase.name === 'reconciling';
  const phaseHTML = {
    ready: '',
    submitting: '<div class="phase" data-testid="phase">Sending to your broker…</div>',
    submitted: `<div class="phase ok" data-testid="phase">Placed with your broker. Broker order ID ${esc(phase.status?.brokerOrderID)} · status ${esc(LIVE_STATE_LABELS[phase.status?.state] ?? phase.status?.state)}.</div>`,
    rejected: `<div class="phase bad" data-testid="phase">Not placed. ${esc(phase.message)}</div>`,
    outcomeUnknown: `<div class="phase warn" data-testid="phase">The connection dropped, so we don't know yet whether your broker received this order. ${esc(phase.message ?? '')}<br>Don't place it again: check with the broker first.</div>`,
    reconciling: '<div class="phase warn" data-testid="phase">Checking with your broker whether the order exists (up to 3 checks)…</div>',
    safeToRetry: '<div class="phase warn" data-testid="phase">Your broker confirms it has no such order. You can send it again: the retry reuses the same order ID, so it still can\'t be placed twice.</div>',
  }[phase.name];
  let action;
  if (phase.name === 'submitted' || phase.name === 'rejected') action = '<button class="button primary" data-action="closeModal" data-testid="done-button">Done</button>';
  else if (phase.name === 'outcomeUnknown') action = '<button class="button primary" data-action="reconcileReview" data-testid="reconcile-button">Check order status with broker</button>';
  else if (phase.name === 'safeToRetry') action = `<button class="button live-place" data-action="placeLive" data-testid="place-button" ${r.acknowledged ? '' : 'disabled'}>Send again (same order ID)</button>`;
  else action = `<button class="button live-place" data-action="placeLive" data-testid="place-button" ${r.acknowledged && !busy ? '' : 'disabled'}>Place LIVE order</button>`;
  const canEdit = ['ready', 'safeToRetry', 'rejected'].includes(phase.name);
  return `<div class="modal review-modal" role="dialog" data-testid="review">
    <div class="modal-head"><h2>Review LIVE order</h2>${busy ? '' : '<button class="icon-button" data-action="closeModal" title="Close">✕</button>'}</div>
    <div class="mode-strip live">LIVE order · real money · sent to ${esc(brokerInfo(model.live.selection(i.market)?.broker)?.name ?? 'your broker')}</div>
    ${reviewRows(i, r.request, extra)}
    ${['ready', 'safeToRetry'].includes(phase.name) ? `<label class="ack"><input type="checkbox" data-model="review.acknowledged" data-testid="live-ack" ${r.acknowledged ? 'checked' : ''}> I have reviewed this LIVE order. It will be sent to my broker with real money.</label>` : ''}
    ${phaseHTML}
    <div class="modal-actions">${canEdit && phase.name !== 'rejected' ? '<button class="button ghost" data-action="editTicket" data-testid="edit-button">Edit</button>' : ''}${action}</div>
  </div>`;
}

function settingsModal(model, ui, s) {
  const live = model.mode === 'live';
  const sim = model.settings.simulation;
  const speeds = [[0.1, 'Calm (0.1 market minute per second)'], [1, 'Normal (1 market minute per second)'], [5, 'Fast (5 market minutes per second)']];
  return `<div class="modal settings-modal" role="dialog" data-testid="settings">
    <div class="modal-head"><h2>Settings</h2><button class="icon-button" data-action="closeModal" title="Close">✕</button></div>
    <section><h3>Trading mode</h3>
      <div class="segmented big"><button class="${cls(!live && 'on paper')}" data-action="setMode" data-mode="paper" data-testid="mode-paper">Paper (virtual money)</button><button class="${cls(live && 'on live')}" data-action="setMode" data-mode="live" data-testid="mode-live">Live (real money)</button></div>
      <div class="muted small">TradeDesk always starts in Paper. Live sends orders through your own backend to your broker.</div>
    </section>
    <section><h3>Paper trading</h3>
      <label>Simulated market speed</label>
      <select data-model="settings.speed" data-testid="speed">${speeds.map(([v, l]) => `<option value="${v}" ${Math.abs(sim.marketMinutesPerTick - v) < 1e-9 ? 'selected' : ''}>${l}</option>`).join('')}${speeds.some(([v]) => Math.abs(sim.marketMinutesPerTick - v) < 1e-9) ? '' : `<option value="${sim.marketMinutesPerTick}" selected>Custom (${sim.marketMinutesPerTick})</option>`}</select>
      <label class="check"><input type="checkbox" data-model="settings.practice" ${sim.practiceOutsideMarketHours ? 'checked' : ''}> Keep simulated prices moving and orders filling when the real exchange is closed</label>
      <button class="button danger ghost" data-action="resetPaper" data-testid="reset-paper">Reset paper account…</button>
    </section>
    <section><h3>Connect broker (live trading)</h3>
      <div class="muted small">Your broker's API key and secret stay on your backend (the <span class="mono">backend/</span> folder of this project). This app stores only the backend address and an app token, encrypted with Windows' own data protection. Setup guide: docs/LIVE_TRADING.md.</div>
      ${['IN', 'US'].map((market) => brokerCard(model, ui, market)).join('')}
    </section>
    <section><h3>About</h3><div class="muted small">TradeDesk ${esc(model.info.version)} · data folder: <span class="mono">${esc(model.info.dataFolder)}</span><br>
      Paper prices are a random simulation, not forecasts. This is software, not financial advice.</div></section>
  </div>`;
}

function brokerCard(model, ui, market) {
  const form = ui.brokerForms[market];
  const conn = model.live.connections[market];
  const sel = model.live.selection(market);
  const info = brokerInfo(form.broker);
  const caps = conn.state === 'connected' ? conn.caps : null;
  const statusText = { notConfigured: 'Not connected', connecting: 'Connecting…', connected: `Connected · ${caps?.environment === 'paper' ? 'broker paper account' : 'live account'}${caps?.accountLabel ? ` · ${caps.accountLabel}` : ''}`, failed: `Failed: ${conn.message}` }[conn.state];
  const kinds = ['stock', 'etf', 'future', 'option'];
  return `<div class="broker-card" data-key="broker-${market}">
    <div class="broker-head"><b>${MARKETS[market].flag} ${esc(MARKETS[market].displayName)}</b><span class="${cls('conn', conn.state)}" data-testid="connection-${market}">${esc(statusText)}</span></div>
    <div class="form two">
      <label>Broker</label>
      <select data-model="broker.${market}.broker" data-testid="broker-select-${market}">${brokersFor(market).map((b) => `<option value="${b.id}" ${b.id === form.broker ? 'selected' : ''}>${esc(b.name)}${b.implemented ? '' : ' (not supported yet)'}</option>`).join('')}</select>
      <label></label><div class="muted small">${esc(info?.scope ?? '')} · <button class="link" data-action="openDocs" data-url="${esc(info?.docs ?? '')}">official API docs</button></div>
      <label>Backend URL</label><input value="${esc(form.url)}" placeholder="http://127.0.0.1:8787" data-model="broker.${market}.url" data-testid="backend-url-${market}" spellcheck="false">
      <label>App token</label><input type="password" value="${esc(form.token)}" placeholder="${sel?.hasToken ? 'Saved (encrypted). Leave empty to keep it.' : 'APP_TOKEN from backend/.env'}" data-model="broker.${market}.token" data-testid="token-${market}" autocomplete="off">
    </div>
    <div class="button-row">
      <button class="button primary" data-action="connect" data-market="${market}" data-testid="connect-${market}" ${info?.implemented ? '' : 'disabled'}>${sel ? 'Save & reconnect' : 'Connect'}</button>
      ${sel ? `<button class="button ghost" data-action="disconnect" data-market="${market}">Disconnect</button>` : ''}
      ${sel?.broker === 'zerodha' ? `<button class="button ghost" data-action="kiteLogin" data-market="${market}">Log in to Kite (needed once a day)</button>` : ''}
    </div>
    ${caps ? `<table class="caps"><tr><th>Exchanges</th><td>${esc(caps.exchanges.map(exchangeName).join(', ') || 'none')}</td></tr>
      <tr><th>Instruments</th><td>${esc(caps.instrumentKinds.map((k) => KIND_LABELS[k]).join(', ') || 'none')}</td></tr>
      <tr><th>Order types</th><td>${esc(caps.orderTypes.map((t) => (t === 'market' ? 'Market' : 'Limit')).join(', ') || 'none')}</td></tr>
      <tr><th>Market data</th><td>${kinds.filter((k) => caps.instrumentKinds.includes(k)).map((k) => `${KIND_LABELS[k]}: ${esc(PRICE_SOURCE_LABELS[dataSource(caps, k)] ?? 'NO DATA')}${caps.marketDataDetail?.[k] ? ` (${esc(caps.marketDataDetail[k])})` : ''}`).join(' · ')}</td></tr>
      ${caps.notes?.length ? `<tr><th>Notes</th><td>${caps.notes.map(esc).join('<br>')}</td></tr>` : ''}</table>` : ''}
  </div>`;
}

function learnModal() {
  return `<div class="modal learn-modal" role="dialog" data-testid="learn">
    <div class="modal-head"><h2>Trading basics</h2><button class="icon-button" data-action="closeModal" title="Close">✕</button></div>
    <div class="learn">
      <p><b>About predictions.</b> No app, indicator or AI can reliably predict short-term prices. TradeDesk does not predict: in Paper mode prices are a random simulation. What it gets exactly right, and tests automatically, is the arithmetic: contract sizes, the money blocked, when an order fills, and what you gained or lost. SEBI found that about 91% of individual F&amp;O traders lost money in FY25.</p>
      <h3>Prices</h3><ul>
        <li><b>Last</b>: the most recent trade. <b>Bid</b>: the best price a buyer will pay now. <b>Ask</b>: the best price a seller will accept. Buying now costs the ask; selling now gets the bid.</li>
        <li><b>SIMULATED / DELAYED / LIVE</b> next to every price says where it came from.</li>
        <li><b>Market hours</b>: NSE 09:15–15:30 IST; US stocks 09:30–16:00 ET; CME futures almost 24 hours on weekdays.</li></ul>
      <h3>Orders</h3><ul>
        <li><b>Market</b>: fill now at whatever the price is. Fast, but the price isn't guaranteed.</li>
        <li><b>Limit</b>: only at your price or better. A buy limit at ₹1,530 fills only when someone sells at ₹1,530 or less. If the price never gets there, the order waits under Orders → Open.</li>
        <li><b>Try it</b>: search RELIANCE → Buy → Limit → Bid −1% → Review → Place. Then press −1% under Practice controls a few times and watch it fill.</li></ul>
      <h3>Futures</h3><ul>
        <li>An agreement to buy or sell on a fixed future date (expiry) at today's agreed price. They trade in lots: 1 NIFTY lot = 65 × the index; 1 ES contract = $50 × the index; 1 CL contract = 1,000 barrels.</li>
        <li><b>Value</b> = price × lot size × multiplier. NIFTY at 26,050 × 65 = ₹16,93,250 for one lot.</li>
        <li><b>Margin</b> is the deposit the broker blocks (paper mode: 12% for index futures, about ₹2 lakh per NIFTY lot). A 1% move in NIFTY is about ₹16,900, roughly 8% of that margin.</li></ul>
      <h3>Options</h3><ul>
        <li><b>Call (CE)</b>: the right to buy at the strike until expiry; gains when the price rises. <b>Put (PE)</b>: the right to sell; gains when the price falls.</li>
        <li>You pay the <b>premium</b> × lot size × multiplier. NIFTY 26000 CE at ₹180 × 65 = ₹11,700. A buyer can lose at most the premium; a seller (writer) can lose far more, so brokers block large margins.</li>
        <li>Options lose value every day as expiry approaches (time decay). Most short-dated out-of-the-money options expire worthless.</li></ul>
      <h3>Portfolio</h3><ul>
        <li><b>Equity</b> = cash + value of stocks and options + open futures P&amp;L. <b>Available to trade</b> = cash − margin blocked − money held for open orders.</li>
        <li><b>Unrealised P&amp;L</b> is on positions you still hold; <b>realised P&amp;L</b> is locked in when you close.</li></ul>
      <h3>Good habits</h3><ol><li>Before every order, read the value and margin on the review screen and ask what you lose if it moves 5% against you.</li><li>Prefer limit orders.</li><li>Know the expiry of everything you hold.</li><li>Trade small. Write down why you entered each trade.</li></ol>
      <p class="muted small">Education, not investment advice. India residents: RBI's Liberalised Remittance Scheme does not allow sending margin money abroad for leveraged trading.</p>
    </div></div>`;
}

