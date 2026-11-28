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
  const essential = cookies.find(cookie => cookie.name === "_shopify_essential");
  if (!essential) return null;
  return cookies.map(cookie => `${cookie.name}=${cookie.value}`).join("; ");
}

async function ensurePermission(origin) {
  const pattern = `${origin}/*`;
  if (await browser.permissions.contains({ origins: [pattern] })) return true;
  return browser.permissions.request({ origins: [pattern] });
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

$("connect").addEventListener("click", async () => {
  const button = $("connect");
  button.disabled = true;
  setStatus("Reading session…");
  try {
    let origin = normalizeOrigin($("tracker").value);
    const order = $("order").value.trim() || await activeOrderLink();
    if (!origin) throw new Error("Enter the tracker address, for example http://umbrel.local:3535.");
    if (!order) throw new Error("Open the XTEINK order page, or paste the order link.");

    const granted = await ensurePermission(origin);
    if (!granted) throw new Error("Firefox blocked access to the tracker address.");

    const cookie = await cookieHeader();
    if (!cookie) throw new Error("No XTEINK session. Sign in at account.xteink.com, then retry.");

    setStatus("Sending…");
    let summary;
    try {
      summary = await send(origin, order, cookie);
    } catch (error) {
      if (origin.startsWith("https://")) {
        origin = origin.replace(/^https:/, "http:");
        summary = await send(origin, order, cookie);
      } else {
        throw error;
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
});

(async () => {
  const { trackerUrl } = await browser.storage.local.get("trackerUrl");
  const detected = await trackerFromTabs();
  $("tracker").value = trackerUrl || detected || "http://umbrel.local:3535";
  const order = await activeOrderLink();
  if (order) $("order").value = order;
  if (trackerUrl && order) setStatus("Ready.");
})();
