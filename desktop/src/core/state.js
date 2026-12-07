// What is saved across launches: paper balances, orders, trades, positions, watchlist, simulator prices and settings.
// Trading mode is intentionally not saved: the app always starts in Paper.

import { freshAccountState } from './engine.js';
import { DEFAULT_SIMULATION } from './simulator.js';

export const SCHEMA_VERSION = 1;

export function defaultSettings() {
  return { selectedMarket: 'IN', simulation: { ...DEFAULT_SIMULATION } };
}

export function buildState({ paper, watchlist, simulator, settings, now }) {
  return { schemaVersion: SCHEMA_VERSION, savedAt: now, paper, watchlist, simulator, settings };
}

function isAccount(a, currency) {
  return a && a.currency === currency && [a.startingBalance, a.cash, a.realizedPnL].every(Number.isFinite);
}

/** Validates saved JSON. Returns null for anything unreadable, so the app starts fresh instead of crashing. */
export function decodeState(json) {
  let s = json;
  if (typeof json === 'string') {
    try { s = JSON.parse(json); } catch { return null; }
  }
  if (!s || typeof s !== 'object' || s.schemaVersion !== SCHEMA_VERSION) return null;
  const paper = s.paper;
  const paperOK = paper && isAccount(paper.INR, 'INR') && isAccount(paper.USD, 'USD')
    && Array.isArray(paper.orders) && Array.isArray(paper.trades) && Array.isArray(paper.positions);
  const settings = { ...defaultSettings(), ...(s.settings ?? {}) };
  settings.simulation = { ...DEFAULT_SIMULATION, ...(s.settings?.simulation ?? {}) };
  if (!['IN', 'US'].includes(settings.selectedMarket)) settings.selectedMarket = 'IN';
  return {
    schemaVersion: SCHEMA_VERSION,
    savedAt: s.savedAt ?? null,
    paper: paperOK ? paper : freshAccountState(),
    watchlist: Array.isArray(s.watchlist) ? s.watchlist.filter((w) => w?.instrument?.id) : null,
    simulator: s.simulator ?? null,
    settings,
  };
}
