import { TZ } from './time.js';

export const MARKETS = {
  IN: { id: 'IN', currency: 'INR', displayName: 'India', shortName: 'India', flag: '🇮🇳', timeZone: TZ.india },
  US: { id: 'US', currency: 'USD', displayName: 'United States', shortName: 'US', flag: '🇺🇸', timeZone: TZ.newYork },
};
export const MARKET_IDS = ['IN', 'US'];

export const CURRENCIES = {
  INR: { id: 'INR', symbol: '₹', locale: 'en-IN', market: 'IN' },
  USD: { id: 'USD', symbol: '$', locale: 'en-US', market: 'US' },
};

/** Exchange / segment codes. F&O segments use the codes Indian brokers use (NFO = NSE F&O, BFO = BSE F&O). */
export const EXCHANGES = {
  NSE: { displayName: 'NSE', market: 'IN' },
  BSE: { displayName: 'BSE', market: 'IN' },
  NFO: { displayName: 'NSE F&O', market: 'IN' },
  BFO: { displayName: 'BSE F&O', market: 'IN' },
  NASDAQ: { displayName: 'Nasdaq', market: 'US' },
  NYSE: { displayName: 'NYSE', market: 'US' },
  NYSEARCA: { displayName: 'NYSE Arca', market: 'US' },
  CBOE: { displayName: 'Cboe', market: 'US' },
  OPRA: { displayName: 'US Options (OPRA)', market: 'US' },
  CME: { displayName: 'CME Globex', market: 'US' },
  NYMEX: { displayName: 'NYMEX', market: 'US' },
  COMEX: { displayName: 'COMEX', market: 'US' },
  MCX: { displayName: 'MCX', market: 'IN' },
  CDS: { displayName: 'NSE Currency', market: 'IN' },
};

export function exchangeName(code) { return EXCHANGES[code]?.displayName ?? code; }
export function currencyOf(market) { return MARKETS[market]?.currency ?? 'USD'; }

export const KIND_LABELS = { stock: 'Stock', etf: 'ETF', index: 'Index', future: 'Future', option: 'Option' };

export const PRICE_SOURCE_LABELS = { simulated: 'SIMULATED', delayed: 'DELAYED', live: 'LIVE' };
