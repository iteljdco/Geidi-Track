// POST /api/provision/local — one-click LOCAL provisioning.
//
// Validates a small set of controlled parameters, then spawns a KNOWN internal
// wrapper script with no shell and user data passed only via env vars (never
// interpolated into a command). Local single-instance only — no cloud, DNS,
// TLS, Supabase project creation, billing, auth, or fleet automation.
//
// The raw Taiga token is never handled here; provisioning stores only the
// tokenRef indirection and the Control Plane resolves it from its own env.
import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Strict, allow-list validation. Anything outside these shapes is rejected.
const CLIENT_REF_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9\-_/]{0,60}$/;
const NAME_RE = /^[\w \-./()]{1,60}$/;

const WRAPPER = path.resolve(process.cwd(), "..", "scripts", "provision-local-instance.mjs");
const PROVISION_TIMEOUT_MS = 8 * 60 * 1000;
const RESULT_MARKER = "__PROVISION_RESULT__ ";

interface ProvisionResult {
  ok: boolean;
  created?: boolean;
  instance?: {
    id: string;
    clientRef: string;
    name: string;
    webUrl: string;
    apiUrl: string;
    projectId?: number;
    projectSlug?: string;
  };
  port?: number;
  tokenRef?: string;
  health?: { status: string; reachable?: boolean; authOk?: boolean; latencyMs?: number; reason?: string };
  scaffold?: unknown;
  error?: string;
  step?: string;
}

export async function POST(req: Request): Promise<Response> {
  // Local-only guard: the wrapper must exist on disk (it isn't shipped in the
  // container image, so this endpoint is inert there).
  if (!existsSync(WRAPPER)) {
    return NextResponse.json(
      { ok: false, error: "local provisioning is not available in this environment" },
      { status: 501 },
    );
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  // Reject any attempt to smuggle a raw token through this endpoint.
  if ("token" in body || "appToken" in body || "tokenRef" in body) {
    return NextResponse.json({ ok: false, error: "tokens are not accepted here; tokenRef is managed internally" }, { status: 400 });
  }

  // Per-client instance parameters (no defaults — each call creates a distinct
  // isolated instance). projectId is NOT accepted: the project is created in the
  // new Taiga instance and its id is returned.
  const clientRef = String(body.clientRef ?? "").trim();
  const name = String(body.name ?? "").trim();
  const projectSlug = String(body.projectSlug ?? "").trim();
  const portRaw = body.port;
  const hasPort = portRaw !== undefined && portRaw !== null && String(portRaw).trim() !== "";
  const port = hasPort ? Number(portRaw) : undefined;

  const problems: string[] = [];
  if (!CLIENT_REF_RE.test(clientRef)) problems.push("clientRef must be lowercase letters/digits/hyphens (2-41 chars)");
  if (!NAME_RE.test(name)) problems.push("name has invalid characters or length (max 60)");
  if (!SLUG_RE.test(projectSlug)) problems.push("slug is invalid");
  if (clientRef === "local-taiga") problems.push("clientRef 'local-taiga' is reserved for the canonical instance");
  if (hasPort && (!Number.isInteger(port) || (port as number) < 1024 || (port as number) > 65535 || port === 9000)) {
    problems.push("port must be an integer 1024-65535 and not 9000 (canonical)");
  }
  if (problems.length) {
    return NextResponse.json({ ok: false, error: problems.join("; ") }, { status: 400 });
  }

  const cpBase = process.env.GEIDI_CP_BASE_URL || "http://127.0.0.1:3000";

  const env: Record<string, string> = {
    PROVISION_CLIENT_REF: clientRef,
    PROVISION_NAME: name,
    PROVISION_SLUG: projectSlug,
    GEIDI_CP_BASE_URL: cpBase,
  };
  if (hasPort) env.PROVISION_PORT = String(port);

  const { result, code } = await runWrapper(env);

  if (result) {
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  }
  return NextResponse.json(
    { ok: false, error: `provisioning failed (exit ${code ?? "unknown"})` },
    { status: 500 },
  );
}

function runWrapper(extraEnv: Record<string, string>): Promise<{ result: ProvisionResult | null; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [WRAPPER], {
      cwd: path.dirname(WRAPPER),
      shell: false,
      env: { ...process.env, ...extraEnv },
    });

    let out = "";
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString();
    });
    // Drain stderr (the wrapper streams logs there) so the pipe never blocks.
    child.stderr.on("data", () => {});

    const timer = setTimeout(() => child.kill("SIGTERM"), PROVISION_TIMEOUT_MS);

    child.on("error", () => {
      clearTimeout(timer);
      resolve({ result: { ok: false, error: "provisioning wrapper could not be started" }, code: null });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ result: extractResult(out), code });
    });
  });
}

function extractResult(stdout: string): ProvisionResult | null {
  const line = stdout
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.startsWith(RESULT_MARKER));
  if (!line) return null;
  try {
    return JSON.parse(line.slice(RESULT_MARKER.length)) as ProvisionResult;
  } catch {
    return null;
  }
}
