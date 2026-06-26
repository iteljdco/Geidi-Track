#!/usr/bin/env node
// =============================================================================
// provision-local.mjs — the simplest provisioning pipeline.
//
// Idempotent. Provisions the EXISTING local Taiga instance and registers it in
// the local Geidi Track Control Plane, then verifies it end to end:
//
//   1. Bootstrap Taiga      — docker compose up -d + wait for the API
//   2. Register instance    — create in Geidi Track, or reconcile if it exists
//   3. Run health           — authenticated probe through the registry
//   4. Run Test EDA         — file a sample ticket (dedupes on re-run)
//
// Re-running is safe: step 1 is a no-op if Taiga is up, step 2 converges to the
// desired record, step 3 re-checks, step 4 returns the same issue.
//
// NOT in scope (deliberately): cloud infra, DNS, TLS, billing, monitoring,
// multi-client automation. Local only.
//
// The script never handles the raw Taiga token. It stores only the tokenRef
// indirection (env:EDA_BOT_APP_TOKEN); Geidi Track resolves it from its own env.
//
// Usage:
//   node scripts/provision-local.mjs
//
// Config (env overrides, all optional):
//   GEIDI_CP_BASE_URL      Control Plane base       (default http://127.0.0.1:3000)
//   TAIGA_API_BASE         Taiga REST API base      (default http://localhost:9000/api/v1)
//   TAIGA_WEB_BASE         Taiga browser base       (default http://localhost:9000)
//   TAIGA_COMPOSE_DIR      compose dir to bring up  (default ../taiga-platform/docker)
//   CLIENT_REF             routing key              (default local-taiga)
//   INSTANCE_NAME          display name             (default Local Taiga)
//   PROJECT_ID             Taiga project id         (default 2)
//   PROJECT_SLUG           Taiga project slug       (default intake-1)
//   TOKEN_REF             token indirection         (default env:EDA_BOT_APP_TOKEN)
//   SKIP_TAIGA_BOOTSTRAP   "1" to skip docker up    (default off)
// =============================================================================

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

if (typeof fetch !== "function") {
  console.error("This script needs Node 18+ (global fetch). Current:", process.version);
  process.exit(1);
}

const cfg = {
  cpBase: trimSlash(process.env.GEIDI_CP_BASE_URL || "http://127.0.0.1:3000"),
  taigaApiBase: trimSlash(process.env.TAIGA_API_BASE || "http://localhost:9000/api/v1"),
  taigaWebBase: trimSlash(process.env.TAIGA_WEB_BASE || "http://localhost:9000"),
  composeDir: process.env.TAIGA_COMPOSE_DIR || path.resolve(__dirname, "../taiga-platform/docker"),
  clientRef: process.env.CLIENT_REF || "local-taiga",
  name: process.env.INSTANCE_NAME || "Local Taiga",
  projectId: Number(process.env.PROJECT_ID || 2),
  projectSlug: process.env.PROJECT_SLUG || "intake-1",
  tokenRef: process.env.TOKEN_REF || "env:EDA_BOT_APP_TOKEN",
  skipBootstrap: process.env.SKIP_TAIGA_BOOTSTRAP === "1",
  skipTestEda: process.env.SKIP_TEST_EDA === "1",
};

// The instance record this pipeline converges the registry toward.
const desired = {
  clientRef: cfg.clientRef,
  name: cfg.name,
  apiBaseUrl: cfg.taigaApiBase,
  webBaseUrl: cfg.taigaWebBase,
  projectId: cfg.projectId,
  projectSlug: cfg.projectSlug,
  tokenRef: cfg.tokenRef,
  enabled: true,
};

const RECONCILE_FIELDS = ["name", "apiBaseUrl", "webBaseUrl", "projectId", "projectSlug", "tokenRef", "enabled"];

main().catch((err) => {
  console.error(`\n✗ FAILED: ${err.message}`);
  process.exit(1);
});

async function main() {
  console.log("Geidi Track — local provisioning pipeline");
  console.log(`  Control Plane : ${cfg.cpBase}`);
  console.log(`  Taiga API     : ${cfg.taigaApiBase}`);
  console.log(`  Instance      : ${cfg.name} (clientRef=${cfg.clientRef}, project=${cfg.projectSlug}/${cfg.projectId})`);

  await step(1, "Bootstrap Taiga", bootstrapTaiga);
  const instance = await step(2, "Register instance", registerInstance);
  await step(3, "Run health", () => runHealth(instance.id));

  let eda = null;
  if (cfg.skipTestEda) {
    console.log("\n==> [4/4] Run Test EDA — skipped (SKIP_TEST_EDA=1)");
  } else {
    eda = await step(4, "Run Test EDA", () => runTestEda(instance.id));
  }

  console.log("\n✓ Provisioning complete.");
  console.log(`  Instance id : ${instance.id}`);
  console.log(`  Resolve     : ${cfg.cpBase}/api/resolve?clientRef=${cfg.clientRef}`);
  console.log(`  Detail      : ${cfg.cpBase}/instances/${instance.id}`);
  if (eda?.deepLink) console.log(`  Test ticket : ${eda.deepLink}`);
}

// ---- Step 1: bootstrap Taiga -----------------------------------------------

async function bootstrapTaiga() {
  if (cfg.skipBootstrap) {
    console.log("   SKIP_TAIGA_BOOTSTRAP=1 — skipping docker compose up.");
  } else {
    console.log(`   docker compose up -d  (cwd: ${cfg.composeDir})`);
    await runCommand("docker", ["compose", "up", "-d"], { cwd: cfg.composeDir });
  }

  console.log("   Waiting for the Taiga API to respond…");
  await waitFor(
    async () => {
      const res = await tryFetch(`${cfg.taigaApiBase}/`);
      return res.ok;
    },
    { tries: 60, delayMs: 2000, label: `Taiga API at ${cfg.taigaApiBase}` },
  );
  console.log("   Taiga API is reachable.");

  console.log("   Checking the Control Plane is running…");
  const cp = await tryFetch(`${cfg.cpBase}/api/instances`);
  if (!cp.ok) {
    throw new Error(
      `Control Plane not reachable at ${cfg.cpBase}. Start Geidi Track first ` +
        `(npm run dev in geidi-track/, or docker compose up -d), then re-run.`,
    );
  }
  console.log("   Control Plane is reachable.");
}

// ---- Step 2: register / reconcile ------------------------------------------

async function registerInstance() {
  const list = await getJson(`${cfg.cpBase}/api/instances`);
  const existing = Array.isArray(list) ? list.find((i) => i.clientRef === cfg.clientRef) : null;

  if (!existing) {
    console.log(`   Not registered yet — creating "${cfg.clientRef}".`);
    const created = await sendJson("POST", `${cfg.cpBase}/api/instances`, desired);
    console.log(`   Created instance id ${created.id}.`);
    return created;
  }

  // Full record (the list may omit fields); compare what we manage.
  const full = await getJson(`${cfg.cpBase}/api/instances/${existing.id}`);
  const drift = RECONCILE_FIELDS.filter((k) => String(full[k]) !== String(desired[k]));

  if (drift.length === 0) {
    console.log(`   Already registered and up to date (id ${existing.id}).`);
    return full;
  }

  console.log(`   Already registered (id ${existing.id}); reconciling: ${drift.join(", ")}.`);
  const patch = Object.fromEntries(drift.map((k) => [k, desired[k]]));
  const updated = await sendJson("PATCH", `${cfg.cpBase}/api/instances/${existing.id}`, patch);
  console.log("   Reconciled.");
  return updated;
}

// ---- Step 3: health ---------------------------------------------------------

async function runHealth(id) {
  const res = await tryFetch(`${cfg.cpBase}/api/instances/${id}/health`, { headers: { Accept: "application/json" } });
  const body = await res.json().catch(() => null);

  if (res.ok) {
    console.log(
      `   Healthy — reachable=${body?.reachable} authOk=${body?.authOk} ` +
        `latency=${body?.latencyMs ?? "?"}ms checkedAt=${body?.checkedAt ?? "?"}`,
    );
    return body;
  }
  if (res.status === 502) {
    const reason = body?.error || (body?.reachable ? "authentication failed" : "instance unreachable");
    throw new Error(`Health check failed (unhealthy): ${reason}`);
  }
  throw new Error(`Health check failed (HTTP ${res.status}): ${body?.error ?? "unknown error"}`);
}

// ---- Step 4: Test EDA -------------------------------------------------------

async function runTestEda(id) {
  const res = await tryFetch(`${cfg.cpBase}/api/instances/${id}/test-eda`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
  });
  const body = await res.json().catch(() => null);

  if (res.ok) {
    console.log(`   Filed: issue #${body?.ref} (externalId ${body?.externalId}, status "${body?.status}").`);
    console.log(`   ${body?.message ?? "Test ticket ready."}`);
    if (body?.deepLink) console.log(`   Deep link: ${body.deepLink}`);
    return body;
  }
  throw new Error(`Test EDA failed (HTTP ${res.status}): ${body?.error ?? body?.message ?? "unknown error"}`);
}

// ---- helpers ----------------------------------------------------------------

function trimSlash(u) {
  return u.replace(/\/+$/, "");
}

async function step(n, title, fn) {
  console.log(`\n==> [${n}/4] ${title}`);
  const out = await fn();
  return out;
}

function runCommand(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "inherit", shell: false, ...opts });
    child.on("error", (e) => reject(new Error(`${cmd} not runnable: ${e.message}`)));
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(" ")} exited with code ${code}`)),
    );
  });
}

// fetch that never throws on network error — returns { ok:false } instead, so
// polling and reachability checks can branch cleanly.
async function tryFetch(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10000);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch {
    return { ok: false, status: 0, json: async () => null };
  } finally {
    clearTimeout(t);
  }
}

async function getJson(url) {
  const res = await tryFetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status || "no response"}`);
  return res.json();
}

async function sendJson(method, url, payload) {
  const res = await tryFetch(url, {
    method,
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${url} -> HTTP ${res.status || "no response"}: ${body?.error ?? "failed"}`);
  return body;
}

async function waitFor(check, { tries, delayMs, label }) {
  for (let i = 1; i <= tries; i++) {
    if (await check()) return;
    if (i === tries) break;
    if (i === 1 || i % 5 === 0) console.log(`   …still waiting for ${label} (${i}/${tries})`);
    await sleep(delayMs);
  }
  throw new Error(`Timed out waiting for ${label} after ${(tries * delayMs) / 1000}s`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
