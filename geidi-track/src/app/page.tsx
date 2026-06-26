"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";

// Shape returned by GET /api/instances. Never includes a token - the registry
// stores only `tokenRef`.
interface InstanceRow {
  id: string;
  name: string;
  clientRef: string;
  apiBaseUrl: string;
  webBaseUrl: string;
  projectId: number;
  projectSlug: string;
  enabled: boolean;
}

interface HealthResponse {
  reachable?: boolean;
  authOk?: boolean;
  latencyMs?: number;
  checkedAt?: string;
  error?: string;
}

type HealthState = {
  status: "checking" | "healthy" | "offline";
  message: string;
  latencyMs?: number;
  checkedAt?: string;
};

type TestEdaState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "success"; message: string; deepLink?: string }
  | { status: "error"; message: string };

type EdaDialog = {
  instanceName: string;
  message: string;
  deepLink?: string;
};

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; instances: InstanceRow[] };

const CHECKING_HEALTH: HealthState = { status: "checking", message: "Checking" };

function healthFromResponse(res: Response, body: HealthResponse | null): HealthState {
  if (res.ok && body?.reachable && body.authOk) {
    return {
      status: "healthy",
      message: "Healthy",
      latencyMs: body.latencyMs,
      checkedAt: body.checkedAt,
    };
  }
  return {
    status: "offline",
    message: body?.error ?? "Offline",
    latencyMs: body?.latencyMs,
    checkedAt: body?.checkedAt,
  };
}

function displayUrl(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function payloadMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of ["message", "status", "result"]) {
      if (typeof record[key] === "string" && record[key]) return record[key];
    }
  }
  return fallback;
}

function payloadDeepLink(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const record = payload as Record<string, unknown>;
  for (const key of ["deepLink", "deep_link", "url", "link", "issueUrl", "taigaUrl"]) {
    if (typeof record[key] === "string" && record[key]) return record[key];
  }
  return undefined;
}

async function runTestEda(instanceId: string): Promise<{ message: string; deepLink?: string }> {
  const endpoints = [`/api/instances/${instanceId}/test-eda`, "/api/test-eda"];
  let notFound = false;

  for (const endpoint of endpoints) {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ instanceId }),
    });
    const body = (await res.json().catch(() => null)) as unknown;
    if (res.status === 404) {
      notFound = true;
      continue;
    }
    if (!res.ok) {
      throw new Error(payloadMessage(body, `Test EDA returned HTTP ${res.status}`));
    }
    return {
      message: payloadMessage(body, "EDA test completed successfully."),
      deepLink: payloadDeepLink(body),
    };
  }

  throw new Error(notFound ? "Test EDA endpoint is not available yet." : "Test EDA failed.");
}

function HealthPill({ health }: { health: HealthState }) {
  return (
    <span className={`health-pill health-pill--${health.status}`} title={health.message}>
      <span className="health-dot" aria-hidden="true" />
      {health.status === "checking" ? "Checking" : health.status === "healthy" ? "Healthy" : "Offline"}
    </span>
  );
}

function EmptyPanel() {
  return (
    <section className="empty-state" aria-labelledby="empty-title">
      <div className="empty-illustration" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div>
        <p className="eyebrow">No instances</p>
        <h2 id="empty-title">Register your first Taiga instance.</h2>
        <p>Connect a Taiga project, then use the control plane to watch health, routing, and EDA readiness.</p>
      </div>
      <Link className="btn btn--primary" href="/instances/new">
        Add Client
      </Link>
    </section>
  );
}

export default function ControlPlanePage() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [health, setHealth] = useState<Record<string, HealthState>>({});
  const [tests, setTests] = useState<Record<string, TestEdaState>>({});
  const [edaDialog, setEdaDialog] = useState<EdaDialog | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Modal: close on Escape and move focus into the dialog when it opens.
  useEffect(() => {
    if (!edaDialog) return;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setEdaDialog(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [edaDialog]);

  useEffect(() => {
    let active = true;
    fetch("/api/instances", { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) throw new Error(`registry returned HTTP ${res.status}`);
        return (await res.json()) as InstanceRow[];
      })
      .then((instances) => {
        if (active) setState({ status: "ready", instances });
      })
      .catch((err: unknown) => {
        if (active) {
          setState({ status: "error", message: err instanceof Error ? err.message : "failed to load" });
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const instanceKey = state.status === "ready" ? state.instances.map((inst) => inst.id).join("|") : "";

  useEffect(() => {
    if (state.status !== "ready") return;
    let active = true;
    const next: Record<string, HealthState> = {};
    for (const inst of state.instances) next[inst.id] = CHECKING_HEALTH;
    setHealth(next);

    for (const inst of state.instances) {
      fetch(`/api/instances/${inst.id}/health`, { headers: { Accept: "application/json" } })
        .then(async (res) => {
          const body = (await res.json().catch(() => null)) as HealthResponse | null;
          if (active) setHealth((prev) => ({ ...prev, [inst.id]: healthFromResponse(res, body) }));
        })
        .catch(() => {
          if (active) setHealth((prev) => ({ ...prev, [inst.id]: { status: "offline", message: "Offline" } }));
        });
    }

    return () => {
      active = false;
    };
  }, [state, instanceKey]);

  async function onTestEda(instance: InstanceRow) {
    setTests((prev) => ({ ...prev, [instance.id]: { status: "testing" } }));
    try {
      const result = await runTestEda(instance.id);
      setTests((prev) => ({ ...prev, [instance.id]: { status: "success", ...result } }));
      setEdaDialog({ instanceName: instance.name, ...result });
    } catch (err: unknown) {
      setTests((prev) => ({
        ...prev,
        [instance.id]: { status: "error", message: err instanceof Error ? err.message : "Test EDA failed." },
      }));
    }
  }

  const instances = state.status === "ready" ? state.instances : [];
  const enabledCount = instances.filter((inst) => inst.enabled).length;
  const healthyCount = instances.filter((inst) => health[inst.id]?.status === "healthy").length;
  const checkingCount = instances.filter((inst) => (health[inst.id] ?? CHECKING_HEALTH).status === "checking").length;
  const offlineCount = instances.filter((inst) => health[inst.id]?.status === "offline").length;
  const attentionCount = checkingCount + offlineCount;
  const healthScore = instances.length === 0 ? 0 : Math.round((healthyCount / instances.length) * 100);
  const registryCoverage = instances.length === 0 ? 0 : Math.round((enabledCount / instances.length) * 100);

  return (
    <section className="page-shell control-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">Control Plane</h1>
          <p className="page-subtitle">
            The registry of Taiga instances EDA resolves against — each one&apos;s routing key, live health, and the
            config <code>/api/resolve</code> hands back. Tokens stay as references, never values.
          </p>
        </div>
        <Link className="btn btn--primary" href="/instances/new">
          Add Client
        </Link>
      </header>

      <div className="status-region" aria-live="polite">
        {state.status === "loading" && (
          <p className="status status--loading" role="status">
            Loading control plane...
          </p>
        )}
        {state.status === "error" && (
          <p className="status status--error" role="alert">
            Could not load instances: {state.message}
          </p>
        )}
      </div>

      {state.status === "ready" && instances.length === 0 && <EmptyPanel />}

      {state.status === "ready" && instances.length > 0 && (
        <>
          <section className="metric-grid" aria-label="Control plane metrics">
            <article className="stat-card">
              <span className="stat-icon stat-icon--instances" aria-hidden="true" />
              <div>
                <strong>{instances.length}</strong>
                <span>Registry Records</span>
              </div>
            </article>
            <article className="stat-card">
              <span className="stat-icon stat-icon--users" aria-hidden="true" />
              <div>
                <strong>{enabledCount}</strong>
                <span>Active Instances</span>
              </div>
            </article>
            <article className="stat-card">
              <span className="stat-icon stat-icon--cpu" aria-hidden="true" />
              <div>
                <strong>{healthyCount}</strong>
                <span>Healthy Routes</span>
              </div>
            </article>
            <article className="stat-card">
              <span className="stat-icon stat-icon--memory" aria-hidden="true" />
              <div>
                <strong>{attentionCount}</strong>
                <span>Needs Attention</span>
              </div>
            </article>
          </section>

          <section className="cp-module-grid" aria-label="Control Plane sub-modules">
            <article className="module-card module-card--primary">
              <span className="module-card__label">Fleet Registry</span>
              <h2>Source of truth</h2>
              <p>Client routing records, instance URLs, enabled state, project mapping, and credential references.</p>
              <strong>{instances.length} registry {instances.length === 1 ? "row" : "rows"}</strong>
            </article>
            <article className="module-card">
              <span className="module-card__label">Provisioning Orchestrator</span>
              <h2>Operator workflow</h2>
              <p>Add client is surfaced now; suspend, offboard, and upgrade states are ready for workflow expansion.</p>
              <strong>Manual v1</strong>
            </article>
            <article className="module-card">
              <span className="module-card__label">Billing & Plans</span>
              <h2>Plan surface</h2>
              <p>Plan and usage hooks are represented in the UI without changing the registry data model.</p>
              <strong>Planned</strong>
            </article>
            <article className="module-card">
              <span className="module-card__label">Fleet Monitoring</span>
              <h2>Health signals</h2>
              <p>Live probes show reachable/authenticated instances and separate checking or offline routes.</p>
              <strong>{healthScore}% healthy</strong>
            </article>
            <article className="module-card">
              <span className="module-card__label">Credentials Reference</span>
              <h2>Refs, not secrets</h2>
              <p>The UI reinforces tokenRef indirection and never asks operators for raw app tokens.</p>
              <strong>{registryCoverage}% enabled</strong>
            </article>
            <article className="module-card">
              <span className="module-card__label">CP API</span>
              <h2>Programmatic surface</h2>
              <p>Resolve, instance registry, health, and EDA test calls stay visible as Control Plane capabilities.</p>
              <strong>REST ready</strong>
            </article>
          </section>

          <section className="overview-grid">
            <article className="panel panel--wide">
              <div className="panel-header">
                <h2>Fleet Registry Overview</h2>
                <span>{checkingCount > 0 ? `${checkingCount} checking` : `${healthyCount} healthy`}</span>
              </div>
              <div className="soft-table" role="table" aria-label="Instance overview">
                <div className="soft-table__row soft-table__row--head" role="row">
                  <span role="columnheader">Client / Instance</span>
                  <span role="columnheader">Registry Key</span>
                  <span role="columnheader">Status</span>
                  <span role="columnheader">Instance URL</span>
                  <span role="columnheader">EDA</span>
                </div>
                {instances.slice(0, 6).map((inst) => {
                  const instanceHealth = health[inst.id] ?? CHECKING_HEALTH;
                  const testState = tests[inst.id] ?? { status: "idle" };
                  return (
                    <div className="soft-table__row" role="row" key={inst.id}>
                      <span role="cell">
                        <Link className="table-link" href={`/instances/${inst.id}`}>
                          {inst.name}
                        </Link>
                      </span>
                      <span role="cell" className="cell-mono">{inst.clientRef}</span>
                      <span role="cell">
                        <HealthPill health={instanceHealth} />
                      </span>
                      <span role="cell">{displayUrl(inst.webBaseUrl || inst.apiBaseUrl)}</span>
                      <span role="cell">
                        <button
                          className={`mini-action${testState.status === "error" ? " mini-action--failed" : ""}`}
                          type="button"
                          disabled={testState.status === "testing"}
                          title={testState.status === "error" ? testState.message : undefined}
                          onClick={() => onTestEda(inst)}
                        >
                          {testState.status === "testing"
                            ? "Testing"
                            : testState.status === "error"
                              ? "Retry"
                              : "Test"}
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="panel-actions">
                <Link className="btn btn--secondary" href="/instances/new">
                  Add Client
                </Link>
                <Link className="btn btn--ghost" href="/admin">
                  Open Admin UI
                </Link>
              </div>
            </article>

            <aside className="side-stack" aria-label="System panels">
              <article className="panel">
                <div className="panel-header">
                  <h2>Fleet Monitoring</h2>
                </div>
                <div className="line-chart" aria-hidden="true">
                  <span style={{ height: "30%" }} />
                  <span style={{ height: "48%" }} />
                  <span style={{ height: "40%" }} />
                  <span style={{ height: "56%" }} />
                  <span style={{ height: "70%" }} />
                  <span style={{ height: "58%" }} />
                  <span style={{ height: "44%" }} />
                  <span style={{ height: `${Math.max(24, healthScore)}%` }} />
                </div>
              </article>

              <article className="panel traffic-panel">
                <div className="panel-header">
                  <h2>Registry Coverage</h2>
                </div>
                <div className="traffic-ring" style={{ "--traffic": `${registryCoverage}%` } as CSSProperties}>
                  <strong>{registryCoverage}%</strong>
                </div>
                <p>{enabledCount} enabled, {instances.length - enabledCount} suspended or disabled</p>
              </article>
            </aside>
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2>Credentials & API Surface</h2>
              <span>{instances.length} registered</span>
            </div>
            <div className="soft-table soft-table--compact" role="table" aria-label="Instances">
              <div className="soft-table__row soft-table__row--head" role="row">
                <span role="columnheader">Instance</span>
                <span role="columnheader">Project</span>
                <span role="columnheader">Status</span>
                <span role="columnheader">CP API Route</span>
                <span role="columnheader">Action</span>
              </div>
              {instances.map((inst) => {
                const instanceHealth = health[inst.id] ?? CHECKING_HEALTH;
                return (
                  <div className="soft-table__row" role="row" key={inst.id}>
                    <span role="cell">{inst.name}</span>
                    <span role="cell">{inst.projectSlug}</span>
                    <span role="cell">
                      <HealthPill health={instanceHealth} />
                    </span>
                    <span role="cell" className="cell-mono">
                      /api/resolve?clientRef={inst.clientRef}
                    </span>
                    <span role="cell">
                      <Link className="mini-action mini-action--link" href={`/instances/${inst.id}`}>
                        Edit
                      </Link>
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}

      {edaDialog && (
        <div className="modal-backdrop" role="presentation" onClick={() => setEdaDialog(null)}>
          <div
            ref={dialogRef}
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="eda-dialog-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-status-icon" aria-hidden="true" />
            <div>
              <p className="eyebrow">EDA test complete</p>
              <h2 id="eda-dialog-title">{edaDialog.instanceName}</h2>
              <p>{edaDialog.message}</p>
            </div>
            <div className="modal-actions">
              {edaDialog.deepLink && (
                <a className="btn btn--primary" href={edaDialog.deepLink} target="_blank" rel="noreferrer">
                  Open deep link
                </a>
              )}
              <button className="btn btn--secondary" type="button" onClick={() => setEdaDialog(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
