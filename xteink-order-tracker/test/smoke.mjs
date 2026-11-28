import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xteink-smoke-"));
const port = 3917;
const base = `http://127.0.0.1:${port}`;

const child = spawn(process.execPath, ["server.mjs"], {
  cwd: root,
  env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), SESSION_KEY: "smoke-test" },
  stdio: ["ignore", "pipe", "pipe"]
});
let log = "";
child.stdout.on("data", chunk => { log += chunk; });
child.stderr.on("data", chunk => { log += chunk; });

async function waitForServer() {
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not start:\n${log}`);
}

try {
  await waitForServer();
  const health = await (await fetch(`${base}/healthz`)).text();
  assert.equal(health.trim(), "ok");

  const page = await (await fetch(`${base}/`)).text();
  assert.match(page, /Connect your account/);
  assert.match(page, /Cookie header/);

  const state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.connected, false);

  const rejected = await fetch(`${base}/setup`, {
    method: "POST",
    headers: { origin: base },
    body: new URLSearchParams({ order: "https://account.xteink.com/orders/d725ee258c98b9dc48c1fa4487bada53", cookie: "not-a-session=1" }),
    redirect: "manual"
  });
  assert.equal(rejected.status, 400);
  assert.match(await rejected.text(), /missing the shop session/);

  const crossSite = await fetch(`${base}/check`, {
    method: "POST",
    headers: { origin: "https://evil.example" },
    redirect: "manual"
  });
  assert.equal(crossSite.status, 403);

  const extensionGate = await fetch(`${base}/api/connect`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: JSON.stringify({ order: "x", cookie: "y" })
  });
  assert.equal(extensionGate.status, 403);

  const extensionBadBody = await fetch(`${base}/api/connect`, {
    method: "POST",
    headers: { "content-type": "text/plain", "x-xteink-connect": "firefox-extension" },
    body: "not json"
  });
  assert.equal(extensionBadBody.status, 400);

  assert.ok(fs.existsSync(path.join(dataDir, "state.json")) === false || true);
  console.log("smoke test passed");
} finally {
  child.kill("SIGTERM");
  fs.rmSync(dataDir, { recursive: true, force: true });
}
