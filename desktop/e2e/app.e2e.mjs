import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, tempDataDir, tid, screenshot, fakeBackend } from './helpers.mjs';

async function openFromSearch(page, query, id) {
  await page.fill(tid('search'), query);
  await page.click(tid(`search-result-${id}`));
  await page.waitForSelector(tid('instrument-title'));
}

test('Stock limit order: review, rests, fills after the price moves, and survives a relaunch', async () => {
  const dataDir = tempDataDir();
  let { app, page, errors } = await launch(dataDir);
  try {
    await assert.doesNotReject(page.waitForSelector(`${tid('mode-banner')}:has-text("PAPER TRADING")`));
    await screenshot(page, '1-watchlist');
    await openFromSearch(page, 'RELIANCE', 'NSE:RELIANCE');
    assert.equal(await page.textContent(tid('instrument-title')), 'RELIANCE');
    assert.match(await page.textContent(tid('price-source')), /SIMULATED/);

    await page.click(tid('buy-button'));
    await page.click(tid('ticket-type-limit'));
    await page.fill(tid('ticket-qty'), '10');
    await page.click(tid('quick-bid-1'));
    const limit = Number((await page.inputValue(tid('ticket-limit'))).replace(/,/g, ''));
    assert.ok(limit > 0);
    await screenshot(page, '2-ticket');
    await page.click(tid('review-button'));
    await page.waitForSelector(tid('review'));
    assert.match(await page.textContent(tid('review-quantity')), /BUY 10 shares/);
    assert.match(await page.textContent(tid('review-contract')), /Reliance Industries \(RELIANCE\) · Stock · NSE · INR/);
    assert.match(await page.textContent(tid('review-requirement')), /₹/);
    await screenshot(page, '3-review');

    // Two clicks in the same instant must still place exactly one order.
    await page.$eval(tid('place-button'), (button) => { button.click(); button.click(); });
    await page.waitForSelector(tid('result'));
    assert.match(await page.textContent(tid('result-message')), /waits under Orders → Open/);
    await page.click(tid('done-button'));

    await page.click(tid('tab-orders'));
    await page.waitForSelector('[data-testid^="order-status-"]');
    const openRows = await page.$$('[data-testid^="order-status-"]');
    assert.equal(openRows.length, 1, 'one order, not two');
    assert.equal(await openRows[0].textContent(), 'Open');

    // Practice controls: push the price down until the ask reaches the limit.
    // Each tab keeps its own page stack: back on Watchlist, RELIANCE is still open.
    await page.click(tid('tab-watchlist'));
    await page.waitForSelector(`${tid('instrument-title')}:has-text("RELIANCE")`);
    for (let k = 0; k < 6; k += 1) {
      await page.click(tid('nudge--1'));
      await page.waitForTimeout(400);
      if (await page.$(`${tid('toast')}:has-text("Filled")`)) break;
    }
    await page.waitForSelector(`${tid('toast')}:has-text("Filled: BUY 10 shares RELIANCE")`, { timeout: 10000 });
    await page.waitForSelector(tid('position-card'));
    await page.click(tid('tab-portfolio'));
    await page.waitForSelector(tid('position-NSE:RELIANCE'));
    assert.match(await page.textContent(tid('position-NSE:RELIANCE')), /Long 10 shares/);
    await screenshot(page, '4-portfolio');
    const cash = await page.textContent(tid('cash'));
    assert.deepEqual(errors, []);
    await app.close();

    ({ app, page, errors } = await launch(dataDir));
    await page.click(tid('tab-portfolio'));
    await page.waitForSelector(tid('position-NSE:RELIANCE'));
    assert.match(await page.textContent(tid('position-NSE:RELIANCE')), /Long 10 shares/);
    assert.equal(await page.textContent(tid('cash')), cash, 'cash is the same after relaunch');
    await page.click(tid('tab-orders'));
    await page.waitForSelector('[data-testid^="order-status-"]:has-text("Filled")');
    assert.ok(fs.existsSync(path.join(dataDir, 'state.json')));
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
  }
});

test('Futures and options in both markets show lot sizes, multipliers and margin', async () => {
  const { app, page, errors } = await launch(tempDataDir());
  try {
    await page.click(tid('tab-markets'));
    const niftyFuture = page.locator('[data-testid^="future-NFO:NIFTY"]').first();
    await niftyFuture.click();
    assert.match(await page.textContent(tid('instrument-title')), /^NIFTY [A-Z]{3} \d{4} FUT$/);
    await page.click(tid('buy-button'));
    await page.fill(tid('ticket-qty'), '2');
    await page.click(tid('review-button'));
    assert.match(await page.textContent(tid('review-quantity')), /BUY 2 lots \(130 units\)/);
    assert.match(await page.textContent(tid('review')), /Margin required \(est\.\)/);
    assert.match(await page.textContent(tid('review-contract')), /Lot size 65 · 1 lot = 65 units/);
    await page.click(tid('place-button'));
    await page.waitForSelector(tid('result'));
    assert.match(await page.textContent(tid('result-message')), /Filled: BUY 2 lots \(130 units\)/);
    await page.click(tid('done-button'));

    // India option chain → ticket for an exact contract.
    await page.click(tid('tab-watchlist'));
    await page.click(`${tid('row-NSE:NIFTY')} .row-main`);
    await page.waitForSelector(tid('chain-section'));
    await page.click(tid('expiry-1'));
    await page.locator('[data-testid^="chain-call-"]').nth(10).click();
    await page.waitForSelector(tid('ticket'));
    assert.match(await page.textContent(tid('ticket')), /NIFTY call option \(CE\) · Strike ₹\d+/);
    await page.click(tid('review-button'));
    assert.match(await page.textContent(tid('review-quantity')), /BUY 1 lot \(65 units\)/);
    assert.match(await page.textContent(tid('review')), /Premium payable/);
    await page.click(tid('place-button'));
    await page.click(tid('done-button'));

    // US: AAPL option ×100 and an ES future.
    await page.click(tid('market-US'));
    await page.click(`${tid('row-NASDAQ:AAPL')} .row-main`);
    await page.waitForSelector(tid('chain-section'));
    await page.locator('[data-testid^="chain-put-"]').nth(10).click();
    assert.match(await page.textContent(tid('ticket')), /Multiplier ×100 · 1 contract = 100 shares/);
    await page.click(tid('ticket-side-sell'));
    await page.click(tid('review-button'));
    assert.match(await page.textContent(tid('review')), /Selling options you don't own/);
    await page.click(tid('edit-button'));
    await page.click(tid('ticket-side-buy'));
    await page.fill(tid('ticket-qty'), '3');
    await page.click(tid('review-button'));
    assert.match(await page.textContent(tid('review-quantity')), /BUY 3 contracts/);
    await page.click(tid('place-button'));
    await page.click(tid('done-button'));

    await page.click(tid('tab-markets'));
    await page.locator('[data-testid^="future-CME:ES"]').first().click();
    assert.match(await page.textContent(tid('instrument-title')), /^ES [A-Z][a-z]{2} \d{4} \(ES[HMUZ]\d\)$/);
    await page.click(tid('sell-button'));
    await page.click(tid('review-button'));
    assert.match(await page.textContent(tid('review')), /\$25,000\.00/);
    await page.click(tid('place-button'));
    await page.click(tid('done-button'));

    await page.click(tid('tab-portfolio'));
    await page.waitForSelector('[data-testid^="position-CME:ES"]');
    assert.match(await page.textContent('[data-testid^="position-CME:ES"]'), /Short 1 contract/);
    assert.match(await page.textContent(tid('margin')), /\$25,000\.00/);
    await screenshot(page, '5-us-portfolio');
    await page.click(tid('market-IN'));
    await page.waitForSelector('[data-testid^="position-NFO:NIFTY"]');
    assert.match(await page.textContent('[data-testid^="position-NFO:NIFTY"]'), /Long 2 lots \(130 units\)/);
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
  }
});

test('Live: red banner, connect broker via backend, review switch, and a dropped connection is checked, not resent', async () => {
  const token = 'e2e-token-0123456789abcdef0123456789abcdef';
  const backend = await fakeBackend({ token });
  const dataDir = tempDataDir();
  const { app, page, errors } = await launch(dataDir);
  try {
    await page.click(tid('settings-button'));
    await page.click(tid('mode-live'));
    await page.waitForSelector(tid('confirm-dialog'));
    await page.click(tid('confirm-button'));
    await page.waitForSelector(`${tid('mode-banner')}:has-text("LIVE TRADING")`);

    await page.fill(tid('backend-url-IN'), backend.url);
    await page.fill(tid('token-IN'), token);
    await page.click(tid('connect-IN'));
    await page.waitForSelector(`${tid('connection-IN')}:has-text("Connected")`);
    await screenshot(page, '6-live-settings');
    const saved = fs.readFileSync(path.join(dataDir, 'broker.json'), 'utf8');
    assert.ok(!saved.includes(token), 'the app token is not stored in plain text');
    await page.keyboard.press('Escape');

    await page.click(`${tid('row-NSE:RELIANCE')} .row-main`);
    await page.waitForSelector(`${tid('price-source')}:has-text("LIVE")`, { timeout: 10000 });
    await page.click(tid('buy-button'));
    await page.click(tid('ticket-type-limit'));
    await page.fill(tid('ticket-limit'), '1500');
    await page.click(tid('review-button'));
    await page.waitForSelector(`${tid('review')}:has-text("Review LIVE order")`);
    assert.equal(await page.isDisabled(tid('place-button')), true, 'Place stays disabled until the review switch is on');
    await page.check(tid('live-ack'));
    await page.waitForSelector(`${tid('place-button')}:not([disabled])`);
    await screenshot(page, '7-live-review');
    await page.click(tid('place-button'));
    await page.waitForSelector(`${tid('phase')}:has-text("Placed with your broker")`, { timeout: 20000 });
    await screenshot(page, '8-live-reconciled');

    const posts = backend.log.filter((r) => r.method === 'POST' && r.path === '/v1/markets/IN/orders');
    const lookups = backend.log.filter((r) => r.path.startsWith('/v1/markets/IN/orders/by-client-id/'));
    assert.equal(posts.length, 1, 'sent exactly once');
    assert.ok(lookups.length >= 1, 'asked the broker after the connection dropped');
    assert.equal(backend.orders.size, 1);
    const [order] = backend.orders.values();
    assert.equal(order.payload.units, 1);
    assert.equal(order.payload.limitPrice, 1500);
    assert.match(order.payload.clientOrderID, /^TD[A-Z2-9]{18}$/);
    assert.ok(backend.log.every((r) => r.auth === `Bearer ${token}`));
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
    await backend.close();
  }
});
