# TradeDesk: paper and live trading for iPhone and Windows (India + US)

TradeDesk is a SwiftUI iPhone app and a Windows desktop app for **stocks, futures and options** on **NSE/BSE (India)** and **US exchanges + CME**.
It starts in **paper trading** with virtual money (₹10,00,000 and $100,000), and needs no account or API key for that.
Live trading goes through a small backend you run yourself, so broker secrets never sit on the phone or PC.

> **Important: this app does not predict prices.** Paper prices are a random simulation, so they are
> not forecasts. The accuracy work went into the parts that *can* be exact: contract sizes, lot sizes and multipliers,
> expiry dates, margin, fill rules and profit/loss. Those parts are covered by automated tests. New to trading? Read
> [docs/TRADING_PRIMER.md](docs/TRADING_PRIMER.md) first.

## What's in the box

| Part | Folder | What it does |
|---|---|---|
| iPhone app | `TradeDesk/` | 4 tabs: **Watchlist, Markets, Orders, Portfolio**. Search, charts, Buy/Sell, futures by expiry, option chains, order review, balances, P&L. |
| Trading engine | `TradingCore/` | Swift package with no UI: contract specs, expiry calendars, market hours and holidays, price simulator, paper-trading engine, margin, persistence, live-order safety. |
| Tests | `TradingCore/Tests`, `TradeDeskUITests/` | 53 engine tests (sizing, limit fills, P&L, duplicate-order prevention, calendars, a full journey with relaunch) and 2 UI tests that drive the real app in the iPhone Simulator. |
| Windows app | `desktop/` | The same app for Windows 10/11 (Electron): same markets, paper engine and live-order safety, ported to JavaScript with 55 engine tests and 3 end-to-end tests that drive the real app. Ships as `TradeDesk-Setup-1.0.0.exe`. |
| Backend | `backend/` | Zero-dependency Node.js server that holds broker keys and talks to **Zerodha Kite Connect** (India) and **Alpaca** (US). It keeps a ledger so that one tap can never become two orders. It has 36 tests. |
| CI | `.github/workflows/ci.yml` | Builds the app with Xcode on a Mac runner, runs the unit and UI tests in an iPhone Simulator, and runs the engine tests on Linux and macOS and the backend tests. A Windows runner tests the desktop app, builds the installer, installs it silently, tests the installed app and uninstalls it. |

### Paper trading (works offline, no sign-up)

- **Markets:**
  - **India:** NIFTY, BANKNIFTY, SENSEX, plus RELIANCE, TCS, HDFCBANK, INFY, ICICIBANK and SBIN.
  - **US:** AAPL, MSFT, NVDA, AMZN, GOOGL, META, TSLA, SPY and QQQ.
- **Futures:**
  - **India:** NIFTY, BANKNIFTY and SENSEX index futures, plus stock futures.
  - **CME:** ES, MES, NQ, MNQ, CL and GC.
- **Options:** NIFTY (weekly and monthly), BANKNIFTY, SENSEX, Indian stock options, and US equity and ETF options (SPY/QQQ dailies).
- **Contract details:** real lot sizes and multipliers, for example NIFTY 65, BANKNIFTY 30, ES ×50, CL 1,000 barrels and US options ×100. Expiry rules follow the exchanges, and holidays move expiries to the previous trading day.
- **Quotes:** every quote shows the exchange, currency, market hours, open/closed status, timestamp and a **SIMULATED / DELAYED / LIVE** label.
- **Orders:** market and limit. A buy limit never fills above its limit, and a sell limit never below it. Each order is reviewed before it is placed, and the review shows the full contract, quantity, multiplier, estimated value, and premium or margin.
- **Accounts:** INR and USD are kept separate. The app shows positions, pending orders, history, and realized and unrealized P&L. Everything is saved and survives relaunch.
- **Practice controls:** a **Practice controls** card on each instrument moves the simulated price, so you can watch a limit order fill.

### Live trading (optional)

- **Look:** Paper and Live look different. Paper has an orange **PAPER TRADING · virtual money** banner and Live has a red **LIVE TRADING · real money** banner. The app always starts in Paper.
- **Connect broker:** you pick your broker separately for India and for the US.
  - Implemented: **Zerodha** (Kite Connect v3) and **Alpaca** (stocks and options; Alpaca has no futures).
  - Listed, but shown as "not supported yet": Upstox, Angel One, Dhan, Fyers, ICICI Direct, IBKR, Schwab, tastytrade and Tradier.
- **Only what your account allows:** the backend reads your account and the app turns on only those exchanges, instrument types, order types and data feeds. Prices are labelled LIVE or DELAYED according to your data plan.
- **Explicit review:** every live order needs a review screen and a switch: *"I have reviewed this LIVE order. It will be sent to my broker with real money."*
- **Safe after a dropped connection:** if the connection drops while sending, the app **asks the broker whether the order exists before allowing a retry**. The retry reuses the same order ID, and the backend refuses to send that ID twice.

Setup steps: [docs/LIVE_TRADING.md](docs/LIVE_TRADING.md).

---

## Install on Windows (desktop app)

Needs Windows 10 or 11, 64-bit. No account or sign-up for paper trading.

1. **Get the installer:** `TradeDesk-Setup-1.0.0.exe`, about 100 MB. On GitHub it is under **Actions** → the latest **CI** run on this branch → **Artifacts** → **TradeDesk-Windows-installer**. That download is a zip; unzip it to get the `.exe`.
2. **Double-click** the installer. Windows shows *"Windows protected your PC"* because the installer isn't code-signed (signing needs a paid certificate). Click **More info → Run anyway**.
3. Choose **Only for me** (no administrator password needed) → **Next** → keep the folder → **Install** → **Finish**. TradeDesk opens in **Paper** mode.
4. Later, open it from the **TradeDesk** icon on the desktop or in the Start menu.

Using it:
- **Tabs and pages:** the sidebar has **Watchlist, Markets, Orders, Portfolio**. Click a row to open its chart, Buy/Sell, futures and option chain. The **India / US** switch is at the top.
- **Search:** type in the search box and press **Enter** to open the first result.
- **Closing windows:** **Esc** closes a ticket or review.
- **Help and settings:** **?** explains the basics, and **⚙ Settings** has paper speed, reset, live trading and the data folder.
- **Saved data:** paper accounts are saved in `%APPDATA%\TradeDesk` and kept if you uninstall. Delete that folder to start fresh.
- **Uninstall:** **Settings → Apps → Installed apps → TradeDesk → Uninstall**.

Live trading on Windows works like on the iPhone:
1. Run the backend from [docs/LIVE_TRADING.md](docs/LIVE_TRADING.md), on this PC or a server.
2. In TradeDesk, open **⚙ Settings → Connect broker (live trading)** and enter the backend URL and app token for India and/or the US. On this PC the URL is `http://127.0.0.1:8787`; anything else must be `https://`.
3. The app token is encrypted with Windows' own data protection (DPAPI). Only the app's background process uses it; the window never sees it.

Run from source and test (needs [Node.js 22](https://nodejs.org)):
```bash
cd desktop
npm install
npm start          # opens the app
npm test           # 55 engine tests: sizing, fills, P&L, duplicates, calendars, pricing, a full journey
npm run e2e        # 3 tests that drive the real app window
npm run dist       # builds dist/TradeDesk-Setup-1.0.0.exe (on Windows)
```

## Run it in Xcode (Mac)

1. **Install Xcode 16 or newer** from the Mac App Store (CI uses Xcode 26.3). Open it once and let it install its components.
2. **Get the code** in Terminal:
   ```bash
   git clone https://github.com/bhargavbamane9-dotcom/bb.git
   cd bb
   git checkout claude/exciting-pascal-m7zhxf   # until this branch is merged
   open TradeDesk.xcodeproj
   ```
3. In Xcode's toolbar, choose the **TradeDesk** scheme and an **iPhone simulator**, for example *iPhone 16*.
4. Press **⌘R**. The app opens in **Paper** mode with sample markets.
5. **Tests:**
   - **⌘U** runs the UI tests (search → limit order → fill → relaunch; futures and options in both markets).
   - The engine tests run in Terminal with `swift test --package-path TradingCore`.
   - The backend tests run with `cd backend && npm test`.

## Install on your iPhone

1. Connect the iPhone with a cable, unlock it, and tap **Trust This Computer**.
2. In Xcode, open **Settings → Accounts** and add your Apple ID. A free account works.
3. In the project navigator, click **TradeDesk**, then the **TradeDesk** target, then **Signing & Capabilities**:
   - tick **Automatically manage signing**;
   - set **Team** to your name (Personal Team);
   - change **Bundle Identifier** from `com.example.TradeDesk` to something unique, for example `com.yourname.TradeDesk`.
4. On the iPhone, turn on **Settings → Privacy & Security → Developer Mode**. The phone restarts; confirm **Turn On**.
5. In Xcode's toolbar, pick **your iPhone** as the run destination and press **⌘R**.
6. The first launch says *Untrusted Developer*. On the iPhone, open **Settings → General → VPN & Device Management**, tap your Apple ID, then **Trust**. Launch the app again.
7. With a free Apple ID, the app stops opening after **7 days**; press ⌘R again to reinstall. A paid Apple Developer Program membership makes it last a year and allows TestFlight.

## Project layout

```
TradeDesk/                 iPhone app (SwiftUI, iOS 17+)
  App/                     AppModel (paper), LiveTradingModel (broker), Keychain
  Views/                   Watchlist, Markets, Instrument (chart, futures, option chain), Orders, Portfolio, Settings
TradingCore/               Swift package, testable on macOS and Linux
  Sources/TradingCore/
    Models/                Market, Exchange, Instrument, Quote, Orders, MarketSchedule (hours + holidays)
    Catalog/               Contract specs, expiry calendars, sample instruments, search, option chains
    Pricing/               Black–Scholes, margin rules
    Simulation/            Seeded random-walk price simulator (labelled SIMULATED)
    Engine/                Fill rules, order preview, paper-trading engine
    Persistence/           JSON state store (Application Support)
    Live/                  Broker protocol, backend client, order-submission coordinator
TradeDeskUITests/          End-to-end UI tests
desktop/                   Windows app (Electron)
  main.cjs, preload.cjs     Window, saved state, encrypted app token, backend calls
  src/core/                 Engine ported from TradingCore (catalog, calendars, simulator, paper engine, live safety)
  src/ui/                   Pages and dialogs
  test/, e2e/               Engine tests and app tests
backend/                   Node.js broker backend (Kite, Alpaca) + tests
docs/                      Trading primer, live-trading setup
```

## Honest limits

- **Simulated prices** are random. A price going up in paper mode says nothing about the real market.
- **Sample instruments** use reference prices from early December 2026. Lot sizes and margins follow published exchange specs as of then, and exchanges revise them. Live mode uses the broker's own lists.
- **Margins in paper mode** are simplified: a % of notional in India, the exchange's per-contract figure for CME, and the Reg-T rule for US short options. Your broker's real margin (SPAN + exposure) will differ; in Live mode, the review shows the broker's figure when its API provides one (Kite does, Alpaca doesn't).
- **NSE holidays:** in paper mode only the fixed-date holidays are built in. Festival dates change every year.
- **India–US cross-border:** RBI's Liberalised Remittance Scheme does not allow remitting **margin** abroad. Check with a qualified advisor before trading US derivatives from India.
- This is software, not financial advice.
