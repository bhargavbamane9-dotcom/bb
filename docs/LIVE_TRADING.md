# Live trading setup

Live trading is optional. Paper trading needs none of this.

```
iPhone (TradeDesk)  ──HTTPS + app token──▶  your backend (backend/)  ──official broker API──▶  Zerodha / Alpaca
  stores: backend URL,                         stores: broker API key + secret,
  app token (Keychain)                         Kite session, order ledger
```

- **What the phone holds:** only the backend address and an app token, kept in the iOS Keychain.
- **What the backend holds:** the broker API key and secret, in `backend/.env`. They never reach the phone.
- **Duplicate protection:** every order carries a client order ID. Zerodha receives it as `tag` and Alpaca as `client_order_id`. The backend records it in `backend/data/ledger.json` before sending, so the same order can't be sent twice.

## 1. Run the backend

You need **Node.js 20 or newer**. The backend has no packages to install.

```bash
cd backend
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # paste the output into APP_TOKEN in .env
npm test        # 36 tests, all with mocked brokers
npm start       # listens on http://127.0.0.1:8787
```

- `GET /health` reports which brokers are configured; it never shows secrets.
- The server listens only on `127.0.0.1` by default. Put HTTPS in front of it. The app refuses plain `http://`, except for `localhost` in the Simulator.

### Make it reachable over HTTPS

- **Simulator test on your Mac:** use backend URL `http://localhost:8787`.
- **A real iPhone:** you need a server with a domain name and HTTPS. A small cloud VM works.
  - **Zerodha needs a static IP** (see section 2), so rent a VM with a fixed or reserved IP.
  - Install [Caddy](https://caddyserver.com), which gets the HTTPS certificate automatically:
    ```
    # /etc/caddy/Caddyfile
    trade.example.com {
        reverse_proxy 127.0.0.1:8787
    }
    ```
  - Set `PUBLIC_URL=https://trade.example.com` in `.env`.
- Keep `backend/data/` between restarts: it holds the Kite session and the order ledger.

## 2. India: Zerodha Kite Connect

Built from the official [Kite Connect v3 docs](https://kite.trade/docs/connect/v3/).

1. Create an app at [developers.kite.trade](https://developers.kite.trade). Plans:
   - **Personal** (free): orders, positions and margins, but **no market data**.
   - **Connect** (₹500/month per app): adds live quotes ([Zerodha: API charges](https://support.zerodha.com/category/trading-and-markets/general-kite/kite-api/articles/what-are-the-charges-for-kite-apis)).
2. **Redirect URL:** set it to `https://YOUR-DOMAIN/v1/auth/kite/callback`.
3. **Static IP:** SEBI's rules for retail API trading require **order APIs to come from the static IP registered on your Kite app**. Register your server's public IP in the developer console.
4. In `.env`, set `KITE_API_KEY` and `KITE_API_SECRET`.
   - **Products:** stocks use `KITE_PRODUCT_EQUITY=CNC` (delivery) and F&O uses `KITE_PRODUCT_FNO=NRML` (carry forward). Use `MIS` for intraday.
   - **Market orders** get `market_protection` from `KITE_MARKET_PROTECTION`. `-1` means automatic.
5. **Log in once a day.** Kite sessions end at **6:00 AM IST**. In the app, open **Settings → Connect broker → India → Log in to Kite (needed once a day)**. Sign in on Zerodha's page; the backend receives the session.

What the backend asks Kite:

- **Capabilities:** `/user/profile` gives the exchanges and order types enabled on your account.
  - NSE, BSE, NFO and BFO are supported. MCX and currency segments are shown as "not supported yet".
  - A quote probe checks whether you have market data. Without it, prices show **NO DATA** instead of pretending to be live.
- **Orders:**
  - Placed with `POST /orders/regular`, with quantity in units: lots × lot size, e.g. 2 lots of NIFTY = 130.
  - Found again with `GET /orders` by `tag`.
  - Cancelled with `DELETE /orders/regular/:id`.
- **Margin estimate on the review screen:** `POST /margins/orders`.
- **Instruments** for search, futures and option chains: the daily `/instruments` dump.

## 3. US: Alpaca

Built from the official [Alpaca API docs](https://docs.alpaca.markets).

1. Sign up at [alpaca.markets](https://alpaca.markets). Get API keys from the **paper** dashboard first.
   - Paper uses Alpaca's real systems with fake money.
   - Live accounts depend on your country of residence.
2. In `.env`, set `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY` and `ALPACA_ENV=paper`. Use `live` only when you mean it.
3. **Data feeds:**
   - `ALPACA_STOCK_FEED=iex` is free and real-time, but **IEX only** (a small slice of US volume). The app labels it so.
   - `sip` (paid) covers all exchanges.
   - `ALPACA_OPTIONS_FEED=indicative` (free) is **delayed**. `opra` (paid) is real-time.
4. **Options** need options trading level **2** or higher on your Alpaca account (buying calls and puts). Alpaca does not allow naked short options.
5. **Alpaca has no futures.** US futures stay paper-only in TradeDesk.

## 4. Connect the app

1. **Settings → Trading mode → Live**, then confirm **Switch to Live**. The banner turns red: **LIVE TRADING · real money**.
2. **Settings → Connect broker**. For each market (🇮🇳 India, 🇺🇸 US):
   - choose your broker (each has a link to its official API docs);
   - enter the **Backend URL** and the **App token** from `.env`;
   - tap **Connect**.
3. The app shows what your account allows: exchanges, instrument types, order types, and LIVE, DELAYED or NO DATA for each instrument type. Everything else stays disabled.

## 5. Placing a live order, and what happens if the network drops

1. Ticket → **Review**. The review shows the full contract, quantity, size, estimated value, and the broker's margin and charges when available.
2. Turn on *"I have reviewed this LIVE order…"*, then tap **Place**.
3. **If the connection drops or times out**, the app does **not** offer "try again" straight away:
   - It asks the backend, which asks the broker, whether an order with this client order ID exists. It checks 3 times.
   - **Found:** the order is shown as placed. Nothing is resent.
   - **Broker confirms there is no such order:** you may retry. The retry reuses **the same ID**.
   - **Broker can't be reached:** the app keeps saying the outcome is unknown and offers **Check order status with broker**.
4. The backend enforces the same rules on its side:
   - A second send of an ID that is still being sent gets *409*.
   - Before every send it asks the broker first. If the broker can't be asked, it sends nothing.
   - The same ID with different order details is refused.
   - A send cut off by a backend crash is treated as "unknown" after restart.

## Security checklist

- Never put broker keys in the app. They live only in `backend/.env`, which git ignores.
- Use a long random `APP_TOKEN`; the server refuses to start with one shorter than 32 characters. Rotate it if a phone is lost.
- Serve only over HTTPS, and keep the Node process bound to `127.0.0.1` behind the proxy.
- Back up `backend/data/ledger.json`. It is your record of every order ID sent.

## Cross-border note for Indian residents

RBI's Liberalised Remittance Scheme does not allow sending **margin money** abroad for margin or leveraged trading ([RBI FAQ](https://www.rbi.org.in/Scripts/FAQView.aspx?Id=146)). Get professional advice before trading US derivatives from India.
