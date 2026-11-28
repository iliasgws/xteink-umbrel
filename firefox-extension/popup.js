const $ = id => document.getElementById(id);

function setStatus(text, kind = "") {
  const node = $("status");
  node.textContent = text;
  node.className = kind;
}

function normalizeOrigin(value) {
  const text = value.trim();
  if (!text) return null;
  const withScheme = /^[a-z]+:\/\//i.test(text) ? text : `http://${text}`;
  try {
    const url = new URL(withScheme);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function alternateOrigin(origin) {
  return origin.startsWith("https://")
    ? origin.replace(/^https:/, "http:")
    : origin.replace(/^http:/, "https:");
}

async function activeOrderLink() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) return "";
  const match = tab.url.match(/^https:\/\/account\.xteink\.com\/orders\/[a-z0-9]+/i);
  return match ? match[0] : "";
}

async function trackerFromTabs() {
  const tabs = await browser.tabs.query({});
  const match = tabs
    .map(tab => tab.url || "")
    .find(url => /^https?:\/\/[^/]+:3535(\/|$)/.test(url));
  return match ? normalizeOrigin(match) : "";
}

async function cookieHeader() {
  const cookies = await browser.cookies.getAll({ domain: "account.xteink.com" });
  if (!cookies.length) return null;
  if (!cookies.some(cookie => cookie.name === "_shopify_essential")) return null;
  return cookies.map(cookie => `${cookie.name}=${cookie.value}`).join("; ");
}

async function send(origin, order, cookie) {
  const response = await fetch(`${origin}/api/connect`, {
    method: "POST",
    headers: {
      "content-type": "text/plain",
      "x-xteink-connect": "firefox-extension"
    },
    body: JSON.stringify({ order, cookie }),
    credentials: "include"
  });
  const type = response.headers.get("content-type") || "";
  if (!type.includes("application/json")) {
    throw new Error("The tracker sent a login page. Open the tracker in this browser, sign in to Umbrel, then retry.");
  }
  const body = await response.json();
  if (!response.ok || !body.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body.order;
}

async function connect(origin, permissionPromise) {
  const button = $("connect");
  button.disabled = true;
  try {
    setStatus("Checking permission…");
    const granted = await permissionPromise;
    if (!granted) throw new Error("Firefox blocked access to the tracker address.");

    const order = $("order").value.trim() || await activeOrderLink();
    if (!order) throw new Error("Open the XTEINK order page, or paste the order link.");

    setStatus("Reading session…");
    const cookie = await cookieHeader();
    if (!cookie) throw new Error("No XTEINK session. Sign in at account.xteink.com, then retry.");

    setStatus("Sending…");
    let summary;
    try {
      summary = await send(origin, order, cookie);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      const fallback = alternateOrigin(origin);
      try {
        summary = await send(fallback, order, cookie);
        origin = fallback;
      } catch {
        throw new Error(`Cannot reach the tracker at ${origin}. Check that the app is installed and running.`);
      }
    }

    await browser.storage.local.set({ trackerUrl: origin });
    $("tracker").value = origin;
    setStatus(`Connected: ${summary.name || "order"} · ${summary.status || "saved"}`, "ok");
  } catch (error) {
    setStatus(error.message, "err");
  } finally {
    button.disabled = false;
  }
}

$("connect").addEventListener("click", () => {
  const origin = normalizeOrigin($("tracker").value);
  if (!origin) {
    setStatus("Enter the tracker address, for example http://umbrel.local:3535.", "err");
    return;
  }
  // Firefox drops the click gesture after an await, so request here and await later.
  const permissionPromise = browser.permissions.request({
    origins: [`${origin}/*`, `${alternateOrigin(origin)}/*`]
  });
  connect(origin, permissionPromise);
});

(async () => {
  const { trackerUrl } = await browser.storage.local.get("trackerUrl");
  const detected = await trackerFromTabs();
  $("tracker").value = trackerUrl || detected || "http://umbrel.local:3535";
  const order = await activeOrderLink();
  if (order) $("order").value = order;
  if (trackerUrl && order) setStatus("Ready.");
})();
