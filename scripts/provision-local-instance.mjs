#!/usr/bin/env node
// =============================================================================
// provision-local-instance.mjs — instance-per-client local provisioning.
//
// Creates a NEW, fully isolated Taiga stack for one client and registers it in
// Geidi Track. Isolation:
//   - own Docker Compose project (COMPOSE_PROJECT_NAME) → own containers,
//     network, and volumes
//   - own local Postgres database (per-stack postgres:16 — NOT shared Supabase)
//   - own unique host port + Taiga URL
//   - own user directory (separate DB) and own EDA bot + application token
//   - registered separately in Geidi Track
//
// Pipeline (idempotent throughout):
//   1. allocate a unique port (or use the requested one)
//   2. copy the isolated compose template into a per-client folder
//   3. generate a unique .env (unique secrets + port + project name)
//   4. docker compose up -d for this client's stack
//   5. wait for that instance's Taiga API
//   6. bootstrap Taiga: create the EDA bot superuser + application token, and
//      create/ensure the project (with default template, issues enabled)
//   7. write the per-client token into the Control Plane env (tokenRef target)
//   8. register / reconcile the instance in Geidi Track (tokenRef only)
//   9. health check via a direct authenticated Taiga probe
//
// Parameters arrive ONLY via env vars from the trusted caller. The raw token is
// never printed to the result and never returned over the API — only a tokenRef.
//
// Local-only. No cloud, DNS, TLS, or Supabase project creation.
// =============================================================================

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const RESULT_MARKER = "__PROVISION_RESULT__ ";

const TEMPLATE_DIR = path.resolve(SCRIPTS_DIR, "../taiga-platform/templates/isolated");
const INSTANCES_ROOT = path.resolve(SCRIPTS_DIR, "../taiga-platform/instances");
const CP_ENV_FILE = process.env.PROVISION_CP_ENV_FILE
  ? path.resolve(process.env.PROVISION_CP_ENV_FILE)
  : path.resolve(SCRIPTS_DIR, "../geidi-track/.env.local");

const cfg = {
  cpBase: trimSlash(process.env.GEIDI_CP_BASE_URL || "http://127.0.0.1:3000"),
  clientRef: (process.env.PROVISION_CLIENT_REF || "").trim(),
  name: (process.env.PROVISION_NAME || "").trim(),
  slug: (process.env.PROVISION_SLUG || "").trim(),
  port: process.env.PROVISION_PORT ? Number(process.env.PROVISION_PORT) : null,
  portBase: Number(process.env.PROVISION_PORT_BASE || 9101),
  readyTries: Number(process.env.PROVISION_READY_TRIES || 150), // ~5 min at 2s
  readyDelayMs: Number(process.env.PROVISION_READY_DELAY_MS || 2000),
};

const CLIENT_REF_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9\-_/]{0,60}$/;
const NAME_RE = /^[\w \-./()]{1,60}$/;

main();

async function main() {
  let result;
  try {
    assertValidParams();

    const instanceDir = path.join(INSTANCES_ROOT, cfg.clientRef);
    const envFile = path.join(instanceDir, ".env");
    const webBaseUrl = (port) => `http://localhost:${port}`;
    const apiBaseUrl = (port) => `http://localhost:${port}/api/v1`;
    const tokenVar = `EDA_BOT_APP_TOKEN_${cfg.clientRef.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

    // Idempotency: a clientRef already in the registry reuses its port and is
    // reconciled rather than duplicated.
    const registry = await getJson(`${cfg.cpBase}/api/instances`);
    const existingReg = Array.isArray(registry) ? registry.find((i) => i.clientRef === cfg.clientRef) : null;

    const port = await resolvePort({ existingReg, envFile });

    const scaffold = await ensureScaffold(instanceDir, envFile, port, tokenVar);

    await composeUp(instanceDir);
    await waitForTaiga(apiBaseUrl(port));

    const token = await bootstrapTaigaBot(instanceDir);
    const project = await ensureProject(apiBaseUrl(port), token, cfg.name, cfg.slug);

    await writeTokenToCpEnv(tokenVar, token);

    const instance = await registerInstance({
      existingReg,
      clientRef: cfg.clientRef,
      name: cfg.name,
      apiBaseUrl: apiBaseUrl(port),
      webBaseUrl: webBaseUrl(port),
      projectId: project.id,
      projectSlug: project.slug,
      tokenRef: `env:${tokenVar}`,
    });

    const health = await directHealth(apiBaseUrl(port), token);

    result = {
      ok: health.status === "healthy",
      created: !existingReg,
      instance: {
        id: instance.id,
        clientRef: cfg.clientRef,
        name: cfg.name,
        webUrl: webBaseUrl(port),
        apiUrl: apiBaseUrl(port),
        projectId: project.id,
        projectSlug: project.slug,
      },
      port,
      tokenRef: `env:${tokenVar}`, // reference only — never the token value
      health,
      scaffold,
    };
    if (!result.ok) {
      result.error = `Provisioned, but health is "${health.status}"${health.reason ? `: ${health.reason}` : ""}.`;
    }
  } catch (err) {
    result = { ok: false, step: err.step || "unknown", error: err.message };
  }

  process.stdout.write(`${RESULT_MARKER}${JSON.stringify(result)}\n`);
  process.exit(result.ok ? 0 : 1);
}

// ---- port allocation --------------------------------------------------------

async function resolvePort({ existingReg, envFile }) {
  if (existingReg) {
    const p = portOf(existingReg.webBaseUrl) || portOf(existingReg.apiBaseUrl);
    if (p) return p;
  }
  if (existsSync(envFile)) {
    const prev = parseEnvValue(await fs.readFile(envFile, "utf8"), "TAIGA_HOST_PORT");
    if (prev) return Number(prev);
  }

  const used = new Set([9000]); // canonical local instance
  const reg = await getJson(`${cfg.cpBase}/api/instances`);
  if (Array.isArray(reg)) {
    for (const i of reg) {
      const p = portOf(i.webBaseUrl) || portOf(i.apiBaseUrl);
      if (p) used.add(p);
    }
  }

  if (cfg.port) {
    if (used.has(cfg.port) || !(await portFree(cfg.port))) {
      throw stepError("allocate-port", `requested port ${cfg.port} is already in use`);
    }
    return cfg.port;
  }

  for (let p = cfg.portBase; p < cfg.portBase + 200; p++) {
    if (used.has(p)) continue;
    if (await portFree(p)) return p;
  }
  throw stepError("allocate-port", "no free port found in range");
}

// ---- scaffold: copy template + generate unique .env -------------------------

async function ensureScaffold(instanceDir, envFile, port, tokenVar) {
  let copiedTemplate = false;
  let createdEnv = false;

  if (!existsSync(path.join(instanceDir, "docker-compose.yml"))) {
    await copyDir(TEMPLATE_DIR, instanceDir, new Set([".env"]));
    copiedTemplate = true;
  }

  if (!existsSync(envFile)) {
    await fs.writeFile(envFile, renderEnv(port), "utf8");
    createdEnv = true;
  }

  return { dir: instanceDir, copiedTemplate, createdEnv, port, tokenVar };
}

function renderEnv(port) {
  const project = `geidi-taiga-${cfg.clientRef}`;
  const secret = rand(40);
  const pgPass = rand(18);
  const rabbitPass = rand(18);
  const erlang = crypto.randomBytes(32).toString("hex");
  return [
    `# Generated by provision-local-instance.mjs for client "${cfg.clientRef}". Do not commit.`,
    `COMPOSE_PROJECT_NAME=${project}`,
    `TAIGA_HOST_PORT=${port}`,
    `TAIGA_SECRET_KEY=${secret}`,
    `POSTGRES_HOST=taiga-db`,
    `POSTGRES_PORT=5432`,
    `POSTGRES_DB=taiga`,
    `POSTGRES_USER=taiga`,
    `POSTGRES_PASSWORD=${pgPass}`,
    `TAIGA_SCHEME=http`,
    `TAIGA_DOMAIN=localhost:${port}`,
    `WEBSOCKETS_SCHEME=ws`,
    `SUBPATH=`,
    `PUBLIC_REGISTER_ENABLED=False`,
    `EMAIL_BACKEND=console`,
    `EMAIL_DEFAULT_FROM=no-reply@example.com`,
    `EMAIL_USE_TLS=False`,
    `EMAIL_USE_SSL=False`,
    `EMAIL_HOST=localhost`,
    `EMAIL_PORT=25`,
    `EMAIL_HOST_USER=`,
    `EMAIL_HOST_PASSWORD=`,
    `RABBITMQ_USER=taiga`,
    `RABBITMQ_PASS=${rabbitPass}`,
    `RABBITMQ_VHOST=taiga`,
    `RABBITMQ_ERLANG_COOKIE=${erlang}`,
    `ATTACHMENTS_MAX_AGE=360`,
    `ENABLE_TELEMETRY=False`,
    "",
  ].join("\n");
}

// ---- docker compose ---------------------------------------------------------

function composeUp(instanceDir) {
  return runCommand("docker", ["compose", "up", "-d"], { cwd: instanceDir }, "compose-up");
}

async function waitForTaiga(apiBase) {
  log(`Waiting for Taiga API at ${apiBase} (fresh DB migrates on first boot)…`);
  for (let i = 1; i <= cfg.readyTries; i++) {
    const res = await tryFetch(`${apiBase}/`);
    if (res.ok) {
      log("Taiga API is ready.");
      return;
    }
    if (i === 1 || i % 10 === 0) log(`…still waiting (${i}/${cfg.readyTries})`);
    await sleep(cfg.readyDelayMs);
  }
  throw stepError("wait-taiga", `Taiga API not ready after ${(cfg.readyTries * cfg.readyDelayMs) / 1000}s`);
}

// ---- Taiga bootstrap: EDA bot superuser + application token -----------------

async function bootstrapTaigaBot(instanceDir) {
  const username = "eda-bot";
  const email = `eda-bot@${cfg.clientRef}.local`;
  const password = rand(24);

  // Uses Taiga's OWN ApplicationToken.generate_token() so the token is signed
  // exactly as the authenticator expects. get_or_create makes this idempotent.
  const script = [
    "from django.contrib.auth import get_user_model",
    "from django.apps import apps",
    "User = get_user_model()",
    'Application = apps.get_model("external_apps","Application")',
    'ApplicationToken = apps.get_model("external_apps","ApplicationToken")',
    `u,_ = User.objects.get_or_create(username=${py(username)}, defaults={"email": ${py(email)}, "full_name": "EDA Bot"})`,
    "u.is_superuser = True; u.is_staff = True; u.is_active = True",
    `u.email = u.email or ${py(email)}`,
    `u.set_password(${py(password)}); u.save()`,
    'app,_ = Application.objects.get_or_create(name="Geidi EDA", defaults={"next_url": "http://localhost", "web": "http://localhost"})',
    "at,_ = ApplicationToken.objects.get_or_create(user=u, application=app)",
    "at.generate_token(); at.save()",
    'print("APP_TOKEN=" + at.token)',
    'print("BOOT_OK")',
  ].join("\n");

  const out = await composeExecPython(instanceDir, script);
  const tokenLine = out.split(/\r?\n/).find((l) => l.startsWith("APP_TOKEN="));
  if (!out.includes("BOOT_OK") || !tokenLine) {
    throw stepError("taiga-bot", "could not create the EDA bot / application token");
  }
  return tokenLine.slice("APP_TOKEN=".length).trim();
}

// ---- Taiga project (REST, via the bot token) --------------------------------

async function ensureProject(apiBase, token, name, desiredSlug) {
  const auth = { Authorization: `Application ${token}`, Accept: "application/json" };
  // POST/PATCH bodies need a JSON Content-Type or Taiga answers 415.
  const authJson = { ...auth, "Content-Type": "application/json" };

  // Reuse an existing project with the desired slug if present.
  const mine = await getJson(`${apiBase}/projects`, auth).catch(() => []);
  const found = Array.isArray(mine) ? mine.find((p) => p.slug === desiredSlug) : null;
  if (found) return { id: found.id, slug: found.slug };

  const templates = await getJson(`${apiBase}/project-templates`, auth);
  const tmpl = pickTemplate(templates);
  if (!tmpl) throw stepError("project", "no project template available");

  const created = await sendJson("POST", `${apiBase}/projects`, authJson, {
    name,
    description: "Provisioned by Geidi Track",
    creation_template: tmpl,
    is_issues_activated: true,
    is_private: true,
  });
  if (!created?.id) throw stepError("project", "project creation returned no id");

  // Try to set the desired slug; fall back to whatever Taiga assigned.
  let slug = created.slug;
  if (desiredSlug && desiredSlug !== created.slug) {
    const patched = await sendJson("PATCH", `${apiBase}/projects/${created.id}`, authJson, { slug: desiredSlug }).catch(
      () => null,
    );
    if (patched?.slug) slug = patched.slug;
  }
  return { id: created.id, slug };
}

function pickTemplate(templates) {
  if (!Array.isArray(templates) || templates.length === 0) return null;
  const kanban = templates.find((t) => /kanban/i.test(t.slug || t.name || ""));
  return (kanban || templates[0]).id;
}

// ---- Control Plane: token env + registration --------------------------------

async function writeTokenToCpEnv(varName, token) {
  let content = "";
  if (existsSync(CP_ENV_FILE)) content = await fs.readFile(CP_ENV_FILE, "utf8");
  const lines = content.split(/\r?\n/).filter((l) => !l.startsWith(`${varName}=`));
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  lines.push(`${varName}=${token}`, "");
  await fs.writeFile(CP_ENV_FILE, lines.join("\n"), "utf8");
}

async function registerInstance({ existingReg, ...desired }) {
  if (existingReg) {
    const updated = await sendJson("PATCH", `${cfg.cpBase}/api/instances/${existingReg.id}`, jsonHeaders(), {
      name: desired.name,
      apiBaseUrl: desired.apiBaseUrl,
      webBaseUrl: desired.webBaseUrl,
      projectId: desired.projectId,
      projectSlug: desired.projectSlug,
      tokenRef: desired.tokenRef,
      enabled: true,
    });
    return updated;
  }
  const created = await sendJson("POST", `${cfg.cpBase}/api/instances`, jsonHeaders(), {
    clientRef: desired.clientRef,
    name: desired.name,
    apiBaseUrl: desired.apiBaseUrl,
    webBaseUrl: desired.webBaseUrl,
    projectId: desired.projectId,
    projectSlug: desired.projectSlug,
    tokenRef: desired.tokenRef,
    enabled: true,
  });
  return created;
}

// ---- health: direct authenticated probe -------------------------------------

async function directHealth(apiBase, token) {
  const started = Date.now();
  const res = await tryFetch(`${apiBase}/users/me`, {
    headers: { Authorization: `Application ${token}`, Accept: "application/json" },
  });
  const latencyMs = Date.now() - started;
  if (res.ok) return { status: "healthy", reachable: true, authOk: true, latencyMs };
  if (res.status === 0) return { status: "unhealthy", reachable: false, authOk: false, reason: "instance unreachable" };
  return { status: "unhealthy", reachable: true, authOk: false, latencyMs, reason: `auth failed (HTTP ${res.status})` };
}

// ---- validation + utils -----------------------------------------------------

function assertValidParams() {
  const bad = [];
  if (!CLIENT_REF_RE.test(cfg.clientRef)) bad.push("clientRef");
  if (!NAME_RE.test(cfg.name)) bad.push("name");
  if (!SLUG_RE.test(cfg.slug)) bad.push("slug");
  if (cfg.port !== null && (!Number.isInteger(cfg.port) || cfg.port < 1024 || cfg.port > 65535)) bad.push("port");
  if (bad.length) throw stepError("validate", `invalid parameter(s): ${bad.join(", ")}`);
}

function composeExecPython(instanceDir, script) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", ["compose", "exec", "-T", "taiga-back", "python", "manage.py", "shell"], {
      cwd: instanceDir,
      shell: false,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d.toString())); // contains the token — never echoed
    child.stderr.on("data", (d) => {
      err += d.toString();
    });
    child.on("error", (e) => reject(stepError("taiga-bot", `docker exec failed: ${e.message}`)));
    child.on("close", (code) => {
      if (code !== 0 && !out.includes("BOOT_OK")) {
        const last = err.split(/\r?\n/).filter(Boolean).pop() || `exit ${code}`;
        return reject(stepError("taiga-bot", `bootstrap shell failed: ${last}`));
      }
      resolve(out);
    });
    child.stdin.write(script);
    child.stdin.end();
  });
}

function runCommand(cmd, args, opts, step) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "inherit", "inherit"], shell: false, ...opts });
    child.on("error", (e) => reject(stepError(step, `${cmd} not runnable: ${e.message}`)));
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(stepError(step, `${cmd} ${args.join(" ")} exited with code ${code}`)),
    );
  });
}

async function copyDir(src, dest, skip = new Set()) {
  await fs.mkdir(dest, { recursive: true });
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) await copyDir(s, d, skip);
    else if (entry.isFile()) await fs.copyFile(s, d);
  }
}

function portFree(port) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(800);
    sock.once("connect", () => {
      sock.destroy();
      resolve(false); // something is listening
    });
    sock.once("timeout", () => {
      sock.destroy();
      resolve(false);
    });
    sock.once("error", (e) => {
      sock.destroy();
      resolve(e.code === "ECONNREFUSED"); // refused => free
    });
    sock.connect(port, "127.0.0.1");
  });
}

function portOf(url) {
  try {
    const u = new URL(url);
    return u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  } catch {
    return null;
  }
}

function parseEnvValue(content, key) {
  const line = content.split(/\r?\n/).find((l) => l.startsWith(`${key}=`));
  return line ? line.slice(key.length + 1).trim() : null;
}

function jsonHeaders() {
  return { "Content-Type": "application/json", Accept: "application/json" };
}

function rand(bytes) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function py(s) {
  return JSON.stringify(String(s)); // safe Python string literal (JSON is a subset)
}

function stepError(step, message) {
  const e = new Error(message);
  e.step = step;
  return e;
}

function trimSlash(u) {
  return u.replace(/\/+$/, "");
}

function log(msg) {
  process.stderr.write(`[provision:${cfg.clientRef}] ${msg}\n`);
}

async function tryFetch(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15000);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch {
    return { ok: false, status: 0, json: async () => null };
  } finally {
    clearTimeout(t);
  }
}

async function getJson(url, headers = { Accept: "application/json" }) {
  const res = await tryFetch(url, { headers });
  if (!res.ok) throw stepError("control-plane", `GET ${url} -> HTTP ${res.status || "no response"}`);
  return res.json();
}

async function sendJson(method, url, headers, payload) {
  const res = await tryFetch(url, { method, headers, body: JSON.stringify(payload) });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw stepError("request", `${method} ${url} -> HTTP ${res.status || "no response"}: ${body?.error ?? "failed"}`);
  }
  return body;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
