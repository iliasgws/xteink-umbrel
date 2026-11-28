# XTEINK Order Tracker for Umbrel

This community app store serves a small self-hosted tracker for XTEINK orders.

## Install

1. Open **App Store → Community App Stores** in Umbrel.
2. Add `https://github.com/iliasgws/xteink-umbrel`.
3. Install **XTEINK Order Tracker**.
4. Open the app and connect your account.

## Connect the account

The app reads the same JSON responses that the XTEINK account page uses:

- `GET /oauth/token?resource_id=<order>` exchanges the shop session for an access token.
- `POST /customer/api/unstable/graphql` returns status, carrier, tracking number, estimate, and tracking events.

First run:

1. Sign in at `https://account.xteink.com` in a desktop browser.
2. Press `F12` and open **Network**. Reload the page.
3. Select the first `account.xteink.com` request and copy the value of its **Cookie** request header.
4. Paste the cookie and the order link into the app.

The app checks every 30 minutes. It sends a webhook only when a tracked field changes.

## What is stored

- `data/session.enc`: encrypted cookie jar (AES-256-GCM).
- `data/state.json`: order name, status, carrier, tracking number, delivery estimate, last event, and recent check results.

The encryption key comes from `APP_SEED`, or from `data/session.key` when the app runs outside Umbrel. The app never stores the account password, the access token, or the order status URL.

## Optional webhook

Set `WEBHOOK_URL` in the app settings. The app posts JSON with `text`, `status`, and `changes` fields after a real change.

## Local test

```sh
DATA_DIR=/tmp/xteink-data PORT=3000 node xteink-order-tracker/server.mjs
node xteink-order-tracker/test/smoke.mjs
```
