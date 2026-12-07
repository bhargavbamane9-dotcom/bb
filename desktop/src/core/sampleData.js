// Sample instruments for paper trading.
//
// Contract specifications (lot sizes, multipliers, tick sizes, expiry rules) follow the exchanges' published specs as
// of Dec 2026. Starting prices are illustrative and are NOT real market data.

const TUESDAY = 3, THURSDAY = 5, FRIDAY = 6;

function build() {
  const u = [];
  const f = [];
  const o = [];

  // India
  const indiaIndex = (symbol, name, exchange, price, vol) => u.push({
    symbol, name, market: 'IN', exchange, kind: 'index', schedule: 'nse', tickSize: 0.05, samplePrice: price, volatility: vol,
  });
  const indiaStock = (symbol, name, price, vol) => u.push({
    symbol, name, market: 'IN', exchange: 'NSE', kind: 'stock', schedule: 'nse', tickSize: 0.05, samplePrice: price, volatility: vol,
  });
  indiaIndex('NIFTY', 'NIFTY 50', 'NSE', 26050, 0.13);
  indiaIndex('BANKNIFTY', 'NIFTY Bank', 'NSE', 59200, 0.15);
  indiaIndex('SENSEX', 'BSE Sensex', 'BSE', 85400, 0.13);
  indiaStock('RELIANCE', 'Reliance Industries', 1545, 0.24);
  indiaStock('TCS', 'Tata Consultancy Services', 3180, 0.22);
  indiaStock('HDFCBANK', 'HDFC Bank', 1005, 0.20);
  indiaStock('INFY', 'Infosys', 1610, 0.25);
  indiaStock('ICICIBANK', 'ICICI Bank', 1395, 0.22);
  indiaStock('SBIN', 'State Bank of India', 960, 0.26);

  // Index F&O: NSE monthly expiry = last Tuesday; NIFTY weeklies every Tuesday; BANKNIFTY monthly only (weeklies
  // discontinued Nov 2024); SENSEX weeklies on Thursday, monthly = last Thursday. Lot sizes: NIFTY 65, BANKNIFTY 30,
  // SENSEX 20 → 25 from Jan 2027. Margins are estimates: ~12% of notional for index futures and short index options,
  // ~20% for single stocks.
  const indiaIndexFO = (root, exchange, underlyingID, lot, futTick, strikeInterval, weekly, monthlyWeekday) => {
    f.push({
      root, name: `${root} Futures`, underlyingID, market: 'IN', exchange, schedule: 'nse',
      rule: { type: 'monthlyLast', weekday: monthlyWeekday }, expiryHour: 15, expiryMinute: 30, contractsListed: 3,
      lotSize: lot, multiplier: 1, tickSize: futTick, settlement: 'cash',
      margin: { type: 'percentOfNotional', rate: 0.12 }, carryRate: 0.065, symbolStyle: 'india',
    });
    o.push({
      root, underlyingID, market: 'IN', exchange, schedule: 'nse', weeklyWeekday: weekly, dailyExpiries: false,
      monthlyRule: { type: 'monthlyLast', weekday: monthlyWeekday }, shortDatedCount: weekly ? 4 : 0, monthlyCount: 3,
      expiryHour: 15, expiryMinute: 30, strikeInterval, lotSize: lot, multiplier: 1, tickSize: 0.05,
      exerciseStyle: 'european', settlement: 'cash', margin: { type: 'percentOfUnderlying', rate: 0.12 }, symbolStyle: 'india',
    });
  };
  indiaIndexFO('NIFTY', 'NFO', 'NSE:NIFTY', { type: 'fixed', size: 65 }, 0.10, 50, TUESDAY, TUESDAY);
  indiaIndexFO('BANKNIFTY', 'NFO', 'NSE:BANKNIFTY', { type: 'fixed', size: 30 }, 0.20, 100, null, TUESDAY);
  indiaIndexFO('SENSEX', 'BFO', 'BSE:SENSEX', { type: 'changesFrom', month: { year: 2027, month: 1 }, before: 20, after: 25 },
    0.20, 100, THURSDAY, THURSDAY);

  // Stock F&O: monthly only, physically settled at expiry.
  const stockLots = [['RELIANCE', 500, 20], ['TCS', 175, 20], ['HDFCBANK', 550, 10], ['INFY', 400, 20], ['ICICIBANK', 700, 10], ['SBIN', 750, 10]];
  for (const [symbol, lot, strikeInterval] of stockLots) {
    const underlyingID = `NSE:${symbol}`;
    f.push({
      root: symbol, name: `${symbol} Futures`, underlyingID, market: 'IN', exchange: 'NFO', schedule: 'nse',
      rule: { type: 'monthlyLast', weekday: TUESDAY }, expiryHour: 15, expiryMinute: 30, contractsListed: 3,
      lotSize: { type: 'fixed', size: lot }, multiplier: 1, tickSize: 0.05, settlement: 'physical',
      margin: { type: 'percentOfNotional', rate: 0.20 }, carryRate: 0.065, symbolStyle: 'india',
    });
    o.push({
      root: symbol, underlyingID, market: 'IN', exchange: 'NFO', schedule: 'nse', weeklyWeekday: null, dailyExpiries: false,
      monthlyRule: { type: 'monthlyLast', weekday: TUESDAY }, shortDatedCount: 0, monthlyCount: 3, expiryHour: 15,
      expiryMinute: 30, strikeInterval, lotSize: { type: 'fixed', size: lot }, multiplier: 1, tickSize: 0.05,
      exerciseStyle: 'european', settlement: 'physical', margin: { type: 'percentOfUnderlying', rate: 0.20 }, symbolStyle: 'india',
    });
  }

  // United States
  const usIndex = (symbol, name, exchange, schedule, price, vol) => u.push({
    symbol, name, market: 'US', exchange, kind: 'index', schedule, tickSize: 0.01, samplePrice: price, volatility: vol,
  });
  const usStock = (symbol, name, exchange, kind, price, vol) => u.push({
    symbol, name, market: 'US', exchange, kind, schedule: 'usEquity', tickSize: 0.01, samplePrice: price, volatility: vol,
  });
  usIndex('SPX', 'S&P 500 Index', 'CBOE', 'usEquity', 6850, 0.15);
  usIndex('NDX', 'Nasdaq-100 Index', 'NASDAQ', 'usEquity', 25300, 0.18);
  usIndex('WTI', 'WTI Crude Oil (reference)', 'NYMEX', 'cmeGlobex', 61.50, 0.32);
  usIndex('GOLD', 'Gold (reference)', 'COMEX', 'cmeGlobex', 4250, 0.18);
  usStock('AAPL', 'Apple Inc.', 'NASDAQ', 'stock', 278, 0.26);
  usStock('MSFT', 'Microsoft Corp.', 'NASDAQ', 'stock', 485, 0.24);
  usStock('NVDA', 'NVIDIA Corp.', 'NASDAQ', 'stock', 182, 0.45);
  usStock('AMZN', 'Amazon.com Inc.', 'NASDAQ', 'stock', 232, 0.32);
  usStock('GOOGL', 'Alphabet Inc. Class A', 'NASDAQ', 'stock', 305, 0.30);
  usStock('META', 'Meta Platforms Inc.', 'NASDAQ', 'stock', 660, 0.35);
  usStock('TSLA', 'Tesla Inc.', 'NASDAQ', 'stock', 430, 0.55);
  usStock('SPY', 'SPDR S&P 500 ETF Trust', 'NYSEARCA', 'etf', 683, 0.15);
  usStock('QQQ', 'Invesco QQQ Trust', 'NASDAQ', 'etf', 615, 0.19);

  // CME Group futures. Initial margins are approximate per-contract figures (exchange margins change often).
  const cme = (root, name, underlyingID, exchange, rule, hour, minute, listed, multiplier, unit, tick, settlement, margin, carry) => f.push({
    root, name, underlyingID, market: 'US', exchange, schedule: 'cmeGlobex', rule, expiryHour: hour, expiryMinute: minute,
    contractsListed: listed, lotSize: { type: 'fixed', size: 1 }, multiplier, multiplierUnit: unit, tickSize: tick, settlement,
    margin: { type: 'fixedPerContract', perContract: margin }, carryRate: carry, symbolStyle: 'us',
  });
  // ES/NQ: final settlement at the open (09:30 ET) on the 3rd Friday of Mar/Jun/Sep/Dec.
  const quarterly = { type: 'cmeQuarterly' };
  cme('ES', 'E-mini S&P 500', 'CBOE:SPX', 'CME', quarterly, 9, 30, 3, 50, '× S&P 500 index', 0.25, 'cash', 25000, 0.028);
  cme('MES', 'Micro E-mini S&P 500', 'CBOE:SPX', 'CME', quarterly, 9, 30, 3, 5, '× S&P 500 index', 0.25, 'cash', 2500, 0.028);
  cme('NQ', 'E-mini Nasdaq-100', 'NASDAQ:NDX', 'CME', quarterly, 9, 30, 3, 20, '× Nasdaq-100 index', 0.25, 'cash', 40000, 0.032);
  cme('MNQ', 'Micro E-mini Nasdaq-100', 'NASDAQ:NDX', 'CME', quarterly, 9, 30, 3, 2, '× Nasdaq-100 index', 0.25, 'cash', 4000, 0.032);
  cme('CL', 'WTI Crude Oil', 'NYMEX:WTI', 'NYMEX', { type: 'nymexCrude' }, 14, 30, 4, 1000, 'barrels', 0.01, 'physical', 15000, 0.02);
  cme('GC', 'Gold', 'COMEX:GOLD', 'COMEX', { type: 'comexGold' }, 13, 30, 3, 100, 'troy ounces', 0.10, 'physical', 36000, 0.04);

  // US equity options: weeklies every Friday, standard monthly = 3rd Friday, ×100, American, physically settled.
  // Penny Interval Program: SPY/QQQ trade in $0.01 at all prices; others $0.01 under $3 and $0.05 at $3 and above.
  const usOptionables = [['AAPL', 'NASDAQ', 5, false], ['MSFT', 'NASDAQ', 5, false], ['NVDA', 'NASDAQ', 2.5, false],
    ['AMZN', 'NASDAQ', 2.5, false], ['GOOGL', 'NASDAQ', 5, false], ['META', 'NASDAQ', 5, false],
    ['TSLA', 'NASDAQ', 5, false], ['SPY', 'NYSEARCA', 1, true], ['QQQ', 'NASDAQ', 1, true]];
  for (const [symbol, exchange, strikeInterval, allPenny] of usOptionables) {
    o.push({
      root: symbol, underlyingID: `${exchange}:${symbol}`, market: 'US', exchange: 'OPRA', schedule: 'usEquity',
      weeklyWeekday: allPenny ? null : FRIDAY, dailyExpiries: allPenny, monthlyRule: { type: 'monthlyNth', weekday: FRIDAY, n: 3 },
      shortDatedCount: allPenny ? 5 : 4, monthlyCount: 3, expiryHour: 16, expiryMinute: 0, strikeInterval,
      lotSize: { type: 'fixed', size: 1 }, multiplier: 100, tickSize: allPenny ? 0.01 : 0.05, tickSizeBelow3: allPenny ? undefined : 0.01,
      exerciseStyle: 'american', settlement: 'physical', margin: { type: 'regT' }, symbolStyle: 'us',
    });
  }
  return { underlyings: u, futures: f, options: o };
}

export const SAMPLE_DATA = build();
