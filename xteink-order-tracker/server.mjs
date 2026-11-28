import http from "node:http";
import crypto from "node:crypto";
import {
  Store,
  SessionError,
  fetchOrder,
  parseOrderHash,
  parseCookieInput,
  statusLabel,
  changedKeys
} from "./tracker.mjs";

const PORT = Number(process.env.PORT || 3000);
const POLL_MS = Math.max(5, Number(process.env.POLL_MINUTES || 30)) * 60_000;
const WEBHOOK_URL = process.env.WEBHOOK_URL || "";
const DATA_DIR = process.env.DATA_DIR || "/data";

const store = new Store(DATA_DIR);
await store.init();

let checking = false;
let nextCheckAt = null;
let lastError = null;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return String(value);
  return date.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
}

function renderLayout(title, body) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<style>
  :root { --bg:#f6f6f4; --card:#fff; --ink:#1b1b1a; --muted:#6b6b66; --line:#e4e4df; --accent:#1f6f4a; --warn:#a33; }
  @media (prefers-color-scheme: dark) { :root { --bg:#141414; --card:#1d1d1c; --ink:#f1f1ee; --muted:#a3a39d; --line:#2f2f2c; --accent:#72c89b; --warn:#ff8f8f; } }
  * { box-sizing: border-box; }
  body { margin:0; padding:32px 20px 64px; background:var(--bg); color:var(--ink); font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif; }
  main { max-width:660px; margin:0 auto; }
  header { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:24px; }
  h1 { font-size:20px; margin:0; letter-spacing:-0.01em; }
  h2 { font-size:15px; margin:0 0 12px; color:var(--muted); font-weight:600; text-transform:uppercase; letter-spacing:.06em; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:24px; margin-bottom:16px; }
  .pill { display:inline-block; padding:4px 10px; border-radius:999px; background:color-mix(in srgb, var(--accent) 14%, transparent); color:var(--accent); font-size:13px; font-weight:600; }
  .pill.warn { background:color-mix(in srgb, var(--warn) 14%, transparent); color:var(--warn); }
  dl { display:grid; grid-template-columns:140px 1fr; gap:10px 16px; margin:18px 0 0; }
  dt { color:var(--muted); font-size:14px; }
  dd { margin:0; word-break:break-word; }
  a { color:var(--accent); }
  code { font:13px ui-monospace,SFMono-Regular,Menlo,monospace; background:color-mix(in srgb, var(--ink) 6%, transparent); padding:1px 5px; border-radius:5px; }
  textarea, input[type=text] { width:100%; padding:10px 12px; border:1px solid var(--line); border-radius:9px; background:var(--bg); color:var(--ink); font:14px ui-monospace,SFMono-Regular,Menlo,monospace; }
  textarea { min-height:110px; resize:vertical; }
  label { display:block; font-size:14px; color:var(--muted); margin:16px 0 6px; }
  button { font:inherit; font-weight:600; border:1px solid var(--line); background:var(--card); color:var(--ink); padding:9px 16px; border-radius:9px; cursor:pointer; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  .row { display:flex; gap:10px; flex-wrap:wrap; margin-top:18px; }
  .muted { color:var(--muted); font-size:14px; }
  .error { color:var(--warn); font-size:14px; margin-top:12px; }
  ol.steps { margin:0; padding-left:20px; }
  ol.steps li { margin-bottom:10px; }
  ul.checklist { list-style:none; margin:0; padding:0; }
  ul.checklist li { display:flex; justify-content:space-between; gap:16px; padding:8px 0; border-bottom:1px solid var(--line); font-size:14px; }
  ul.checklist li:last-child { border-bottom:0; }
  ul.checklist span:first-child { color:var(--muted); }
</style>
</head>
<body><main>
<header><h1>XTEINK order tracker</h1><a href="/setup">Connection</a></header>
${body}
<p class="muted">Checks every ${Math.round(POLL_MS / 60000)} minutes. Notifications only on change.</p>
</main></body></html>`;
}

function setupPage({ error = "", orderHash = "", cookies = "", flash = "" } = {}) {
  return renderLayout("Connect XTEINK", `
<div class="card">
  <h2>Connect your account</h2>
  <p>Paste the signed-in session from your browser. The tracker uses it to read order JSON. It never saves your password.</p>
  <ol class="steps">
    <li>Open <a href="https://account.xteink.com" rel="noreferrer" target="_blank">account.xteink.com</a> and sign in.</li>
    <li>Press <code>F12</code>, open <strong>Network</strong>, then reload the page.</li>
    <li>Select the first <code>account.xteink.com</code> request. In <strong>Request Headers</strong>, copy the value of <code>Cookie</code>.</li>
    <li>Paste it below with the order link.</li>
  </ol>
  <p class="muted">Faster: use the <a href="https://github.com/iliasgws/xteink-umbrel/tree/main/firefox-extension" rel="noreferrer" target="_blank">Firefox extension</a>. Sign in, open this page, then click the extension. It sends the session in one click.</p>
  ${flash ? `<p class="muted">${escapeHtml(flash)}</p>` : ""}
  ${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
  <form method="post" action="/setup">
    <label for="order">Order link or order ID</label>
    <input id="order" type="text" name="order" required value="${escapeHtml(orderHash)}" placeholder="https://account.xteink.com/orders/d725…">
    <label for="cookie">Cookie header</label>
    <textarea id="cookie" name="cookie" required spellcheck="false" placeholder="name=value; name=value">${escapeHtml(cookies)}</textarea>
    <div class="row"><button class="primary" type="submit">Save and check now</button></div>
  </form>
</div>
<div class="card">
  <h2>What is stored</h2>
  <p class="muted">The cookie is encrypted with AES-256-GCM and kept in the app data folder. The dashboard stores only order status fields: name, status, carrier, tracking number, delivery estimate, and the last tracking event.</p>
</div>`);
}

function dashboardPage(state, session) {
  if (!session) return setupPage({ flash: "No session saved yet." });
  const order = state.order;
  const checks = (state.checks || []).slice(0, 5);
  const status = order ? statusLabel(order.status) : "Waiting for first check";
  const degraded = lastError || checks[0]?.ok === false;
  const tracking = order?.trackingNumber
    ? order.trackingUrl
      ? `<a href="${escapeHtml(order.trackingUrl)}" rel="noreferrer" target="_blank">${escapeHtml(order.trackingNumber)}</a>`
      : escapeHtml(order.trackingNumber)
    : "Not available yet";
  const body = `
<div class="card">
  <h2>${order ? escapeHtml(order.name || "Order") : "Order"}</h2>
  <span class="pill${degraded ? " warn" : ""}">${escapeHtml(status)}</span>
  ${degraded ? `<p class="error">${escapeHtml(lastError || checks[0]?.error || "The last check failed.")}</p>` : ""}
  <dl>
    <dt>Fulfillment</dt><dd>${escapeHtml(statusLabel(order?.status))}</dd>
    <dt>Carrier</dt><dd>${escapeHtml(order?.carrier || "Not available yet")}</dd>
    <dt>Tracking number</dt><dd>${tracking}</dd>
    <dt>Delivery estimate</dt><dd>${escapeHtml(formatDate(order?.estimatedDelivery) || "Not available yet")}</dd>
    <dt>Last event</dt><dd>${order?.lastEvent ? `${escapeHtml(statusLabel(order.lastEvent.status))} · ${escapeHtml(formatDate(order.lastEvent.at))}` : "None"}</dd>
  </dl>
  <div class="row">
    <form method="post" action="/check"><button class="primary" type="submit"${checking ? " disabled" : ""}>${checking ? "Checking…" : "Check now"}</button></form>
    <form method="post" action="/disconnect"><button type="submit">Disconnect</button></form>
  </div>
</div>
<div class="card">
  <h2>Recent checks</h2>
  <ul class="checklist">
    ${checks.length ? checks.map(check => `<li><span>${escapeHtml(formatDate(check.at))}</span><span>${check.ok ? "OK" : escapeHtml(check.error || "Failed")}</span></li>`).join("") : "<li><span>No checks yet.</span><span></span></li>"}
  </ul>
</div>`;
  return renderLayout(order ? `Order ${order.name}` : "XTEINK tracker", body);
}

async function sendWebhook(previous, current) {
  if (!WEBHOOK_URL) return;
  const keys = changedKeys(previous, current);
  const lines = keys.map(key => {
    if (key === "lastEvent") {
      return `Event: ${statusLabel(current.lastEvent?.status)} (${current.lastEvent?.at || "unknown time"})`;
    }
    return `${key}: ${previous?.[key] ?? "none"} → ${current?.[key] ?? "none"}`;
  });
  const payload = {
    app: "xteink-order-tracker",
    order: current.name,
    status: statusLabel(current.status),
    changes: lines,
    text: `XTEINK ${current.name}: ${statusLabel(current.status)}\n${lines.join("\n")}`
  };
  try {
    const response = await fetch(WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!response.ok) console.warn(`Webhook returned HTTP ${response.status}`);
  } catch (error) {
    console.warn(`Webhook failed: ${error.message}`);
  }
}

async function runCheck() {
  if (checking) return null;
  checking = true;
  const state = await store.readState();
  try {
    const session = await store.readSession();
    if (!session) throw new SessionError("Connect your XTEINK account first.");
    const { summary, jar } = await fetchOrder({ jar: session.cookies, orderHash: session.orderHash });
    if (JSON.stringify(jar) !== JSON.stringify(session.cookies)) {
      await store.writeSession({ ...session, cookies: jar });
    }
    const previous = state.order;
    const next = {
      ...state,
      orderHash: session.orderHash,
      order: summary,
      checks: [{ at: new Date().toISOString(), ok: true }, ...(state.checks || [])].slice(0, 30),
      updatedAt: new Date().toISOString()
    };
    await store.writeState(next);
    lastError = null;
    if (previous && changedKeys(previous, summary).length) await sendWebhook(previous, summary);
    return summary;
  } catch (error) {
    lastError = error.message;
    await store.writeState({
      ...state,
      checks: [{ at: new Date().toISOString(), ok: false, error: error.message }, ...(state.checks || [])].slice(0, 30)
    });
    if (error instanceof SessionError) await store.clearSession();
    throw error;
  } finally {
    checking = false;
    nextCheckAt = new Date(Date.now() + POLL_MS);
  }
}

async function readForm(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 100_000) throw new Error("Request body is too large.");
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

async function readJson(request) {
  const raw = await new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", chunk => {
      size += chunk.length;
      if (size > 100_000) reject(new Error("Request body is too large."));
      else chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Invalid JSON.");
  }
}

function sameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function redirect(response, location) {
  response.writeHead(303, { location });
  response.end();
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  try {
    if (request.method === "GET" && url.pathname === "/healthz") {
      response.writeHead(200, { "content-type": "text/plain" });
      return response.end("ok\n");
    }
    if (request.method === "GET" && url.pathname === "/api/state") {
      const state = await store.readState();
      const session = await store.readSession();
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return response.end(JSON.stringify({
        connected: Boolean(session),
        order: state.order,
        checks: (state.checks || []).slice(0, 5),
        lastError,
        nextCheckAt
      }));
    }
    if (request.method === "GET" && url.pathname === "/") {
      const state = await store.readState();
      const session = await store.readSession();
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return response.end(dashboardPage(state, session));
    }
    if (request.method === "GET" && url.pathname === "/setup") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return response.end(setupPage());
    }
    if (request.method === "OPTIONS" && url.pathname === "/api/connect") {
      response.writeHead(204, { "access-control-max-age": "600" });
      return response.end();
    }
    if (request.method === "POST" && url.pathname === "/api/connect") {
      const origin = request.headers.origin || "";
      if (request.headers["x-xteink-connect"] !== "firefox-extension" || /^https?:/i.test(origin)) {
        response.writeHead(403, { "content-type": "application/json" });
        return response.end(JSON.stringify({ ok: false, error: "This endpoint accepts the XTEINK Firefox extension." }));
      }
      let payload;
      try { payload = await readJson(request); } catch (error) {
        response.writeHead(400, { "content-type": "application/json" });
        return response.end(JSON.stringify({ ok: false, error: error.message }));
      }
      const orderHash = parseOrderHash(payload.order);
      const cookies = parseCookieInput(payload.cookie);
      const fail = (status, error) => {
        response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
        return response.end(JSON.stringify({ ok: false, error }));
      };
      if (!orderHash) return fail(400, "The order link is not a valid account.xteink.com order URL.");
      if (!cookies._shopify_essential) return fail(400, "The browser did not send the shop session cookie.");
      await store.writeSession({ orderHash, cookies, savedAt: new Date().toISOString() });
      await store.writeState({ order: null, previous: null, checks: [] });
      try {
        const summary = await runCheck();
        response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        return response.end(JSON.stringify({ ok: true, order: summary }));
      } catch (error) {
        return fail(400, error.message);
      }
    }
    if (request.method === "POST" && !sameOrigin(request)) {
      response.writeHead(403, { "content-type": "text/plain" });
      return response.end("Cross-origin request refused.\n");
    }
    if (request.method === "POST" && url.pathname === "/setup") {
      const form = await readForm(request);
      const orderHash = parseOrderHash(form.get("order"));
      const cookies = parseCookieInput(form.get("cookie"));
      if (!orderHash) {
        response.writeHead(400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return response.end(setupPage({ error: "The order link is not a valid account.xteink.com order URL.", orderHash: form.get("order") || "" }));
      }
      if (!cookies._shopify_essential) {
        response.writeHead(400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return response.end(setupPage({ error: "The cookie value is missing the shop session. Copy the full Cookie header.", orderHash: form.get("order") || "" }));
      }
      await store.writeSession({ orderHash, cookies, savedAt: new Date().toISOString() });
      await store.writeState({ order: null, previous: null, checks: [] });
      try {
        await runCheck();
        return redirect(response, "/");
      } catch (error) {
        response.writeHead(400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return response.end(setupPage({ error: error.message, orderHash }));
      }
    }
    if (request.method === "POST" && url.pathname === "/check") {
      try { await runCheck(); } catch {}
      return redirect(response, "/");
    }
    if (request.method === "POST" && url.pathname === "/disconnect") {
      await store.clearSession();
      await store.writeState({ order: null, previous: null, checks: [] });
      lastError = null;
      return redirect(response, "/");
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("Not found.\n");
  } catch (error) {
    console.error(error.message);
    response.writeHead(500, { "content-type": "text/plain" });
    response.end("Internal error.\n");
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`XTEINK order tracker listening on port ${PORT}`);
});

async function schedule() {
  nextCheckAt = new Date(Date.now() + POLL_MS);
  try {
    const session = await store.readSession();
    if (!session) return;
    await runCheck();
    console.log(`Check complete: ${(await store.readState()).order?.status || "no status"}`);
  } catch (error) {
    console.error(`Check failed: ${error.message}`);
  }
}
await schedule();
setInterval(schedule, POLL_MS);
