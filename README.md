# Deprecated

This Umbrel app is retired. Use the Home Assistant integration instead:

https://github.com/iliasgws/xteink-ha

# XTEINK Order Tracker for Umbrel

This community app store serves a small self-hosted tracker for XTEINK orders.

## Install

1. Open **App Store → Community App Stores** in Umbrel.
2. Add `https://github.com/iliasgws/xteink-umbrel`.
3. Install **XTEINK Order Tracker**.
4. Open the app and connect your account.

## Connect the account

### Firefox extension (one click)

1. Download [`xteink-connect.zip`](../../releases/latest/download/xteink-connect.zip).
2. Open `about:debugging#/runtime/this-firefox`, select **Load Temporary Add-on**, and choose the downloaded zip. Temporary loading skips the signature check.
3. Sign in at `https://account.xteink.com` and open the order page.
4. Click the toolbar icon, then click **Connect**. The popup finds the tracker tab and the order link by itself.

The extension reads the `account.xteink.com` cookies and sends the connect request from a tracker tab, so it is same-origin. It opens that tab when needed. Firefox removes a temporary add-on when it restarts. Load it again only when you need to reconnect.

### Manual fallback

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
