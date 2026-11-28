import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const ACCOUNT_ORIGIN = "https://account.xteink.com";
const GRAPHQL_PATH = "/customer/api/unstable/graphql";
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

const ORDER_QUERY = `query TrackerOrder($orderId: ID!) {
  order(id: $orderId) {
    id
    name
    number
    processedAt
    customerFulfillmentStatus
    fulfillmentStatus
    deliveryPrediction { minDeliveryDate maxDeliveryDate }
    fulfillments(first: 10) {
      edges {
        node {
          status
          latestShipmentStatus
          estimatedDeliveryAt
          trackingInformation { company number url }
          deliveryEstimate { estimatedAfter estimatedBefore onTime }
          events(first: 20) { edges { node { status happenedAt } } }
        }
      }
    }
  }
}`;

const STATUS_LABELS = {
  CONFIRMED: "Confirmed",
  IN_PROGRESS: "In progress",
  FULFILLED: "Fulfilled",
  UNFULFILLED: "Not yet fulfilled",
  PARTIALLY_FULFILLED: "Partly fulfilled",
  RESTOCKED: "Restocked",
  PENDING_FULFILLMENT: "Pending fulfillment",
  OPEN: "Open",
  ON_HOLD: "On hold",
  SCHEDULED: "Scheduled",
  READY_FOR_PICKUP: "Ready for pickup",
  READY_FOR_DELIVERY: "Ready for delivery"
};

export function statusLabel(value) {
  if (!value) return "Unknown";
  return STATUS_LABELS[value] || String(value).toLowerCase().replaceAll("_", " ");
}

export class SessionError extends Error {}

function baseHeaders() {
  return {
    accept: "*/*",
    "accept-language": "en-US",
    "user-agent": USER_AGENT
  };
}

export function parseOrderHash(input) {
  const text = String(input || "").trim();
  if (!text) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return /^[a-z0-9]{16,64}$/i.test(text) ? text : null;
  }
  if (!url.hostname.endsWith("xteink.com")) return null;
  const match = url.pathname.match(/\/orders\/([a-z0-9]{16,64})/i);
  return match ? match[1] : null;
}

export function parseCookieInput(input) {
  const text = String(input || "").trim();
  if (!text) return {};
  if (text.startsWith("[")) {
    const list = JSON.parse(text);
    return Object.fromEntries(
      list
        .filter(item => item && item.name && typeof item.value === "string")
        .map(item => [item.name, item.value])
    );
  }
  const jar = {};
  for (const part of text.replace(/^cookie:\s*/i, "").split(/;\s*/)) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name && value) jar[name] = value;
  }
  return jar;
}

export function cookieHeader(jar) {
  return Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function mergeSetCookie(jar, response) {
  const list = response.headers.getSetCookie?.() || [];
  const next = { ...jar };
  for (const line of list) {
    const [pair] = line.split(";");
    const index = pair.indexOf("=");
    if (index < 1) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (name && value && value !== "deleted") next[name] = value;
  }
  return next;
}

export async function mintToken(jar, orderHash) {
  const response = await fetch(`${ACCOUNT_ORIGIN}/oauth/token?resource_id=${encodeURIComponent(orderHash)}`, {
    headers: { ...baseHeaders(), cookie: cookieHeader(jar) },
    redirect: "manual"
  });
  if (response.status === 401 || response.status === 403) {
    throw new SessionError("The saved XTEINK session is no longer valid. Paste a fresh cookie.");
  }
  if (!response.ok) {
    throw new Error(`Token request failed with HTTP ${response.status}`);
  }
  const body = await response.json();
  if (!body.access_token) throw new SessionError("The account did not return an access token.");
  return { token: body.access_token, jar: mergeSetCookie(jar, response) };
}

export async function fetchOrder({ jar, orderHash }) {
  const { token, jar: rotated } = await mintToken(jar, orderHash);
  const response = await fetch(`${ACCOUNT_ORIGIN}${GRAPHQL_PATH}?operation=TrackerOrder`, {
    method: "POST",
    headers: {
      ...baseHeaders(),
      accept: "application/json",
      "content-type": "application/json",
      authorization: token,
      "x-shopify-resource-context": orderHash,
      cookie: cookieHeader(rotated)
    },
    body: JSON.stringify({
      query: ORDER_QUERY,
      variables: { orderId: `gid://shopify/Order/${orderHash}` },
      operationName: "TrackerOrder"
    })
  });
  if (response.status === 401 || response.status === 403) {
    throw new SessionError("The saved XTEINK session is no longer valid. Paste a fresh cookie.");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.errors?.length) {
    throw new Error(body.errors?.[0]?.message || `Order request failed with HTTP ${response.status}`);
  }
  if (!body.data?.order) throw new Error("The account did not return this order.");
  return { summary: summarize(body.data.order), jar: mergeSetCookie(rotated, response) };
}

export function summarize(order) {
  const nodes = (order.fulfillments?.edges || []).map(edge => edge.node);
  const tracking = nodes.flatMap(node => node.trackingInformation || []);
  const events = nodes
    .flatMap(node => (node.events?.edges || []).map(edge => edge.node))
    .filter(event => event && event.happenedAt)
    .sort((a, b) => String(b.happenedAt).localeCompare(String(a.happenedAt)));
  const estimate =
    order.deliveryPrediction ||
    nodes.map(node => node.deliveryEstimate).find(Boolean) ||
    null;
  const first = tracking[0] || {};
  return {
    name: order.name,
    status: order.customerFulfillmentStatus || order.fulfillmentStatus || null,
    carrier: first.company || null,
    trackingNumber: first.number || null,
    trackingUrl: first.url || null,
    estimatedDelivery:
      estimate?.maxDeliveryDate ||
      nodes.map(node => node.estimatedDeliveryAt).find(Boolean) ||
      null,
    lastEvent: events[0] ? { status: events[0].status, at: events[0].happenedAt } : null,
    shippedAt: order.processedAt || null
  };
}

export function changedKeys(previous, next) {
  const keys = ["name", "status", "carrier", "trackingNumber", "trackingUrl", "estimatedDelivery", "lastEvent"];
  return keys.filter(key => JSON.stringify(previous?.[key] ?? null) !== JSON.stringify(next?.[key] ?? null));
}

// --- storage -------------------------------------------------------------

function encryptionKey() {
  const seed = process.env.SESSION_KEY || process.env.APP_SEED;
  if (seed) return crypto.createHash("sha256").update(`${seed}:xteink-order-tracker`).digest();
  return null;
}

async function keyFromFile(dataDir) {
  const file = path.join(dataDir, "session.key");
  try {
    return Buffer.from((await fs.readFile(file, "utf8")).trim(), "hex");
  } catch {
    const key = crypto.randomBytes(32);
    await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(file, key.toString("hex"), { mode: 0o600 });
    return key;
  }
}

async function resolveKey(dataDir) {
  return encryptionKey() || keyFromFile(dataDir);
}

export function encryptJson(value, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return JSON.stringify({
    v: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64")
  });
}

export function decryptJson(text, key) {
  const { iv, tag, data } = JSON.parse(text);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.sessionFile = path.join(dataDir, "session.enc");
    this.stateFile = path.join(dataDir, "state.json");
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    this.key = await resolveKey(this.dataDir);
  }

  async readSession() {
    try {
      return decryptJson(await fs.readFile(this.sessionFile, "utf8"), this.key);
    } catch {
      return null;
    }
  }

  async writeSession(session) {
    await fs.writeFile(this.sessionFile, encryptJson(session, this.key), { mode: 0o600 });
  }

  async clearSession() {
    await fs.rm(this.sessionFile, { force: true });
  }

  async readState() {
    try {
      return JSON.parse(await fs.readFile(this.stateFile, "utf8"));
    } catch {
      return { order: null, previous: null, checks: [] };
    }
  }

  async writeState(state) {
    await fs.writeFile(this.stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  }
}
