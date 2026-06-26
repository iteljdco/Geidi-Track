"use client";

import { useState } from "react";
import Link from "next/link";

// Result of POST /api/provision/local. Never contains a token — only a tokenRef.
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
  error?: string;
}

interface FormState {
  name: string;
  clientRef: string;
  slug: string;
  port: string; // blank = auto-assign
}

type State =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; result: ProvisionResult }
  | { status: "error"; message: string; result?: ProvisionResult };

const EMPTY: FormState = { name: "", clientRef: "", slug: "", port: "" };

function healthPillClass(status?: string): string {
  if (status === "healthy") return "health-pill--healthy";
  if (status === "unhealthy") return "health-pill--offline";
  return "health-pill--idle";
}

// Suggest a clientRef/slug from the client name (lowercase, hyphenated).
function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 41);
}

export default function ProvisionLocalButton() {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [touchedRef, setTouchedRef] = useState(false);
  const [touchedSlug, setTouchedSlug] = useState(false);
  const [state, setState] = useState<State>({ status: "idle" });

  function setName(name: string) {
    setForm((prev) => ({
      ...prev,
      name,
      clientRef: touchedRef ? prev.clientRef : slugify(name),
      slug: touchedSlug ? prev.slug : slugify(name),
    }));
  }

  async function provision(e: React.FormEvent) {
    e.preventDefault();
    setState({ status: "running" });
    try {
      const res = await fetch("/api/provision/local", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          name: form.name.trim(),
          clientRef: form.clientRef.trim(),
          projectSlug: form.slug.trim(),
          port: form.port.trim() === "" ? undefined : Number(form.port.trim()),
        }),
      });
      const result = (await res.json().catch(() => null)) as ProvisionResult | null;
      if (res.ok && result?.ok) {
        setState({ status: "done", result });
      } else {
        setState({
          status: "error",
          message: result?.error ?? `Provisioning failed (HTTP ${res.status}).`,
          result: result ?? undefined,
        });
      }
    } catch (err: unknown) {
      setState({ status: "error", message: err instanceof Error ? err.message : "Provisioning request failed." });
    }
  }

  const running = state.status === "running";
  const result = state.status === "done" ? state.result : state.status === "error" ? state.result : undefined;

  return (
    <div className="provision-body">
      <p className="provision-lead">
        Create a <strong>new isolated Taiga instance</strong> for a client: its own Docker Compose project, database,
        port, URL, user directory, and EDA bot — then registered here and health-checked. Re-running the same clientRef
        reuses its instance instead of duplicating it.
      </p>

      <form className="provision-form" onSubmit={provision}>
        <div className="provision-grid">
          <div className="form-row">
            <label className="form-label" htmlFor="prov-name">Client name</label>
            <input
              id="prov-name"
              className="form-input"
              placeholder="Acme Corp"
              value={form.name}
              onChange={(e) => setName(e.target.value)}
              disabled={running}
              required
            />
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="prov-ref">clientRef</label>
            <input
              id="prov-ref"
              className="form-input cell-mono"
              placeholder="acme-corp"
              value={form.clientRef}
              onChange={(e) => {
                setTouchedRef(true);
                setForm((prev) => ({ ...prev, clientRef: e.target.value }));
              }}
              disabled={running}
              required
            />
            <span className="field-hint">Lowercase letters, digits, hyphens. Unique routing key.</span>
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="prov-slug">Project slug</label>
            <input
              id="prov-slug"
              className="form-input cell-mono"
              placeholder="acme-corp"
              value={form.slug}
              onChange={(e) => {
                setTouchedSlug(true);
                setForm((prev) => ({ ...prev, slug: e.target.value }));
              }}
              disabled={running}
              required
            />
          </div>
          <div className="form-row">
            <label className="form-label" htmlFor="prov-port">Port</label>
            <input
              id="prov-port"
              className="form-input"
              type="number"
              placeholder="auto-assign"
              value={form.port}
              onChange={(e) => setForm((prev) => ({ ...prev, port: e.target.value }))}
              disabled={running}
            />
            <span className="field-hint">Leave blank to auto-assign a free port.</span>
          </div>
        </div>

        <div className="provision-actions">
          <button type="submit" className="btn btn--primary" disabled={running}>
            {running ? "Provisioning…" : "Create Taiga Instance"}
          </button>
          {running && (
            <span className="status status--loading" role="status">
              Bringing up the stack, bootstrapping the bot, registering, and checking health…
            </span>
          )}
        </div>
      </form>

      {state.status === "done" && (
        <div className="provision-result" role="status" aria-live="polite">
          <p className="inline-note inline-note--ok">
            {state.result.created
              ? "Isolated Taiga instance created, registered, and verified."
              : "Instance already existed — ensured, registered, and verified."}
          </p>
          <ProvisionDetails result={state.result} />
        </div>
      )}

      {state.status === "error" && (
        <div className="provision-result" role="alert" aria-live="assertive">
          <p className="inline-note inline-note--error">{state.message}</p>
          {result?.instance && <ProvisionDetails result={result} />}
        </div>
      )}
    </div>
  );
}

function ProvisionDetails({ result }: { result: ProvisionResult }) {
  const inst = result.instance;
  const health = result.health;
  return (
    <dl className="provision-fields">
      <div className="provision-field">
        <dt>Status</dt>
        <dd>
          <span className={`health-pill ${healthPillClass(health?.status)}`}>
            <span className="health-dot" aria-hidden="true" />
            {health?.status ? health.status[0].toUpperCase() + health.status.slice(1) : "Unknown"}
          </span>
          {health?.latencyMs !== undefined && <span className="provision-latency">{health.latencyMs} ms</span>}
        </dd>
      </div>
      {inst?.id && (
        <div className="provision-field">
          <dt>Instance id</dt>
          <dd className="cell-mono">{inst.id}</dd>
        </div>
      )}
      {result.port !== undefined && (
        <div className="provision-field">
          <dt>Port</dt>
          <dd className="cell-mono">{result.port}</dd>
        </div>
      )}
      {inst?.webUrl && (
        <div className="provision-field">
          <dt>Web URL</dt>
          <dd>
            <a className="table-link cell-mono" href={inst.webUrl} target="_blank" rel="noreferrer">
              {inst.webUrl}
            </a>
          </dd>
        </div>
      )}
      {inst?.apiUrl && (
        <div className="provision-field">
          <dt>API URL</dt>
          <dd className="cell-mono">{inst.apiUrl}</dd>
        </div>
      )}
      {inst?.id && (
        <div className="provision-field">
          <dt>Registry</dt>
          <dd>
            <Link className="table-link" href={`/instances/${inst.id}`}>
              Open instance
            </Link>
          </dd>
        </div>
      )}
    </dl>
  );
}
