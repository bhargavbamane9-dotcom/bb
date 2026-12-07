# Trading primer: what every screen in TradeDesk means

This guide is for someone who has never traded. Read it once, then practise in **Paper** mode, where the money is virtual.

## First, about "predictions"

No app, indicator or AI can reliably predict short-term prices. If one could, it would be the most valuable
thing in finance, and it would not be sold to you. TradeDesk deliberately **does not predict**:

- In Paper mode, prices come from a random simulation. They move realistically, but their direction is a coin flip.
- What TradeDesk does get exactly right, and tests automatically, is the arithmetic: how much a contract is worth,
  how much money is blocked, when an order may fill, and what you gained or lost.

SEBI's studies of Indian futures and options (F&O) traders found that about **91% of individual traders lost money in
FY25**, with net losses over ₹1 lakh crore ([Business Standard](https://www.business-standard.com/markets/news/net-losses-of-traders-in-fo-widens-in-fy25-sebi-study-125070701221_1.html)).
The FY26 follow-up still found **87.7% losing** ([Business Today](https://www.businesstoday.in/personal-finance/story/87-7-of-fo-traders-lost-money-in-fy26-despite-sebi-curbs-why-retail-investors-keep-losing-567419-2026-11-14)).
Practise in Paper mode until you understand *why* each trade made or lost money.

## The basics

| Term | Meaning | Where you see it |
|---|---|---|
| **Stock (share)** | A small piece of ownership in a company, e.g. RELIANCE or AAPL. | Watchlist, Markets → Stocks |
| **Index** | A score made from many stocks, e.g. NIFTY 50, S&P 500. You can't buy an index directly; you trade its futures or options. | Markets → Indices |
| **Exchange** | The marketplace: NSE/BSE (India), Nasdaq/NYSE (US stocks), OPRA (US options), CME (US futures). | Under every price |
| **Last price (LTP)** | The price of the most recent trade. | Big number on each instrument |
| **Bid / Ask** | Bid = the best price someone will pay right now. Ask = the best price someone will sell at. Buying now costs the ask; selling now gets the bid. | Order ticket |
| **Spread** | Ask − bid. A cost you pay every time you trade immediately. | Order ticket |
| **Market hours** | NSE 09:15–15:30 IST; US stocks 09:30–16:00 ET; CME futures almost 24 hours on weekdays. | "NSE · INR · 09:15–15:30 IST · Open" |
| **SIMULATED / DELAYED / LIVE** | Where the price came from: Paper simulation, a delayed feed (often 15 min old), or real-time. | The coloured badge next to the time |

## Orders

- **Market order:** "fill me now at whatever the price is." A buy fills at the **ask** and a sell at the **bid**. It is fast, but the price is not guaranteed.
- **Limit order:** "only at this price or better."
  - A **buy limit at ₹1,530** fills only when someone sells at ₹1,530 or less.
  - A **sell limit at ₹1,560** fills only when someone buys at ₹1,560 or more.
  - If the price never gets there, the order waits under **Orders → Open** until you cancel it or the day ends.
- **Review screen:** before any order is placed you see the exact contract, buy or sell, quantity, contract size, estimated value and the money it needs. Read it every time.

**Try it:** search RELIANCE → **Buy** → choose **Limit** → tap **Bid −1%** → Review → Place.

The order rests (it doesn't fill). In **Practice controls**, tap **-1%** a few times. Once the ask drops to your limit, the order fills and appears in **Portfolio**.

## Futures

A future is an agreement to buy or sell something on a **fixed future date (expiry)** at today's agreed price.

- **Lot size / multiplier:** futures trade in fixed chunks.
  - One **NIFTY** lot = **65 × the index**.
  - One **ES** (E-mini S&P 500) contract = **$50 × the index**.
  - One **CL** (crude oil) contract = **1,000 barrels**.
- **Contract value (notional)** = price × lot size × multiplier.
  - NIFTY at 26,050: 26,050 × 65 = **₹16,93,250** for *one* lot.
- **Margin:** you don't pay the full value; you put up a deposit (margin) that the broker blocks.
  - TradeDesk's paper mode blocks 12% for index futures: about **₹2,03,190** for one NIFTY lot.
  - Real brokers use exchange SPAN margins and will differ.
- **Leverage cuts both ways.** A 1% move in NIFTY (≈ 260 points) is 260.5 × 65 = **₹16,932**. That is about **8% of your margin** from a 1% market move. A 5% fall would wipe out about 40% of it.
- **Expiry:** each contract has a last trading day. The app lists contracts **by expiry**, for example *NIFTY Dec 2026, expires Tue 29 Dec 2026*. NIFTY's monthly expiry is the last Tuesday. Holidays move it to the trading day before.
- **Profit/loss:** long (bought) gains when the price rises; short (sold) gains when it falls. Futures P&L counts in your account every day, even before you close the position.

## Options

An option gives the **buyer** a *right*, not an obligation:

- **Call (CE in India, C in the US):** the right to **buy** at the **strike price** until expiry. Calls gain when the price rises.
- **Put (PE / P):** the right to **sell** at the strike. Puts gain when the price falls.
- **Premium:** the price of the option. You pay **premium × lot size × multiplier**.
  - NIFTY 26000 CE at ₹180: 180 × 65 = **₹11,700**.
  - AAPL put at $3.15: 3.15 × 100 = **$315**.
- **The buyer's maximum loss** is the premium paid. If the option expires worthless, it's all gone. Most short-dated out-of-the-money options do expire worthless.
- **The seller (writer)** receives the premium but takes on potentially **unlimited** risk, so brokers block large margins. TradeDesk shows that margin on the review screen.
- **In / at / out of the money:**
  - A call is **in the money (ITM)** when the price is above the strike; a put when the price is below it.
  - ITM rows in the option chain are shaded.
- **Time decay:** an option loses value every day as expiry approaches if nothing else changes. Weekly options decay fast.
- **Breakeven at expiry** for a call buyer = strike + premium. For the NIFTY example: 26,000 + 180 = **26,180**.

**Reading the option chain:** calls are on the left, **strikes** in the middle and puts on the right. Each row is one strike; the chips at the top choose the expiry. Tap any price to open an order ticket for exactly that contract.

## Your account (Portfolio tab)

| Line | Meaning |
|---|---|
| **Big number at the top** | **Equity**: what the account is worth now = cash + value of stocks and options + open futures P&L. Next to it is your total P&L since the start. |
| **Cash** | Money in the account. India (INR) and US (USD) accounts are kept separate. |
| **Margin blocked** | Money held against open futures and short options. |
| **Held for open orders** | Money set aside for open buy orders so they can't overspend. |
| **Available to trade** | Cash − margin blocked − held for open orders. This is what new orders can use. |
| **Unrealised P&L** | Gain or loss on positions you still hold. It changes with every price tick. |
| **Realised P&L** | Gain or loss locked in by closing (selling what you bought, or buying back what you sold). |

Paper accounts ignore brokerage, taxes and exchange fees. Real trades pay them on every order, and on small, frequent trades they add up fast.

## Habits worth building in Paper mode

1. **Before every order**, read the value and margin on the review screen and ask: *"What do I lose if this moves 5% against me?"*
2. **Prefer limit orders.** You control the price.
3. **Know the expiry** of every future and option you hold.
4. **Trade small.** One lot of NIFTY is a ₹17-lakh position.
5. **Write down why** you entered each trade. Afterwards, check whether the reason was right or you were just lucky.

This is education, not investment advice.
