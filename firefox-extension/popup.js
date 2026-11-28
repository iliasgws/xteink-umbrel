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

function waitForLoad(tabId) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      browser.tabs.onUpdated.removeListener(listener);
      reject(new Error("The tracker tab took too long to load."));
    }, 20000);
    function listener(id, info, tab) {
      if (id !== tabId || info.status !== "complete") return;
      clearTimeout(timer);
      browser.tabs.onUpdated.removeListener(listener);
      resolve(tab);
    }
    browser.tabs.onUpdated.addListener(listener);
    browser.tabs.get(tabId).then(tab => {
      if (tab.status === "complete") {
        clearTimeout(timer);
        browser.tabs.onUpdated.removeListener(listener);
        resolve(tab);
      }
    });
  });
}

async function openTrackerTab(origin) {
  const tabs = await browser.tabs.query({});
  const existing = tabs.find(tab => (tab.url || "").startsWith(`${origin}/`));
  if (existing) return existing;
  const created = await browser.tabs.create({ url: `${origin}/`, active: false });
  return waitForLoad(created.id);
}

async function postFromTab(tab, order, cookie) {
  const body = JSON.stringify(JSON.stringify({ order, cookie }));
  const code = `(async () => {
    const response = await fetch("/api/connect", {
      method: "POST",
      headers: {"content-type": "text/plain", "x-xteink-connect": "firefox-extension"},
      body: ${body}
    });
    return {
      status: response.status,
      type: response.headers.get("content-type") || "",
      text: await response.text()
    };
  })()`;
  const [result] = await browser.tabs.executeScript(tab.id, { code });
  if (!result) throw new Error("The tracker tab did not answer.");
  if (!result.type.includes("application/json")) {
    throw new Error("The tracker shows a login page. Sign in to Umbrel in that tab, then retry.");
  }
  const payload = JSON.parse(result.text);
  if (result.status >= 400 || !payload.ok) throw new Error(payload.error || `HTTP ${result.status}`);
  return payload.order;
}

async function send(origin, order, cookie) {
  const tab = await openTrackerTab(origin);
  if (!(tab.url || "").startsWith(`${origin}/`)) {
    throw new Error("The tracker tab went to another page. Sign in to Umbrel, then retry.");
  }
  return postFromTab(tab, order, cookie);
}

async function connect(origin, permissionPromise) {
  const button = $("connect");
  button.disabled = true;
  try {
    setStatus("Checking permission…");
    let granted;
    try {
      granted = await permissionPromise;
    } catch {
      granted = false;
    }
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
      if (!origin.startsWith("https://")) throw error;
      const fallback = alternateOrigin(origin);
      summary = await send(fallback, order, cookie);
      origin = fallback;
    }

    await browser.storage.local.set({ trackerUrl: origin });
    $("tracker").value = origin;
    setStatus(`Connected: ${summary.name || "order"} · ${summary.status || "saved"}`, "ok");
  } catch (error) {
    setStatus(error.message || String(error), "err");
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
