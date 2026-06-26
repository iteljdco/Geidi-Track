"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

// Full instance shape from GET /api/instances/[id]. tokenRef is an indirection
// (e.g. "env:EDA_BOT_APP_TOKEN") - the raw token is never stored or returned.
interface Instance {
  id: string;
  clientRef: string;
  name: string;
  apiBaseUrl: string;
  projectId: number;
  projectSlug: string;
  webBaseUrl: string;
  tokenRef: string;
  enabled: boolean;
}

// Editable form fields. projectId is kept as a string for the <input>; it is
// coerced to a number on save. clientRef is shown read-only (not PATCH-able).
interface FormState {
  name: string;
  apiBaseUrl: string;
  webBaseUrl: string;
  projectId: string;
  projectSlug: string;
  tokenRef: string;
  enabled: boolean;
}

interface HealthResponse {
  reachable?: boolean;
  authOk?: boolean;
  latencyMs?: number;
  checkedAt?: string;
  error?: string;
}

// On-demand health view. Starts "idle" (not checked); the operator runs the
// probe explicitly. "healthy"/"unhealthy" carry the result fields from the API;
// "error" means the check could not be completed (network, config, not found).
type HealthView =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "healthy"; reachable: boolean; authOk: boolean; latencyMs?: number; checkedAt?: string }
  | { status: "unhealthy"; reachable: boolean; authOk: boolean; latencyMs?: number; checkedAt?: string; reason: string }
  | { status: "error"; message: string };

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

type FormErrors = Partial<Record<keyof FormState, string>>;

type LoadState =
  | { status: "loading" }
  | { status: "notfound" }
  | { status: "error"; message: string }
  | { status: "ready"; clientRef: string };

type SaveState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "saved" }
  | { status: "error"; message: string };

function toForm(inst: Instance): FormState {
  return {
    name: inst.name,
    apiBaseUrl: inst.apiBaseUrl,
    webBaseUrl: inst.webBaseUrl,
    projectId: String(inst.projectId),
    projectSlug: inst.projectSlug,
    tokenRef: inst.tokenRef,
    enabled: inst.enabled,
  };
}

function validate(form: FormState): FormErrors {
  const errors: FormErrors = {};
  if (form.name.trim() === "") errors.name = "Name is required.";
  if (form.apiBaseUrl.trim() === "") errors.apiBaseUrl = "API Base URL is required.";
  if (form.webBaseUrl.trim() === "") errors.webBaseUrl = "Web Base URL is required.";
  if (form.projectId.trim() === "") errors.projectId = "Project ID is required.";
  if (form.projectId.trim() !== "" && Number.isNaN(Number(form.projectId))) errors.projectId = "Project ID must be a number.";
  if (form.projectSlug.trim() === "") errors.projectSlug = "Project Slug is required.";
  if (form.tokenRef.trim() === "") errors.tokenRef = "Token Ref is required.";
  if (form.tokenRef.trim() !== "" && !form.tokenRef.trim().startsWith("env:")) {
    errors.tokenRef = "Token Ref must be an env:<NAME> reference.";
  }
  return errors;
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

function pillFor(view: HealthView): { cls: string; label: string } {
  switch (view.status) {
    case "checking":
      return { cls: "checking", label: "Checking" };
    case "healthy":
      return { cls: "healthy", label: "Healthy" };
    case "unhealthy":
      return { cls: "offline", label: "Unhealthy" };
    case "error":
      return { cls: "offline", label: "Check failed" };
    default:
      return { cls: "idle", label: "Not checked" };
  }
}

function HealthStatusPill({ view }: { view: HealthView }) {
  const p = pillFor(view);
  return (
    <span className={`health-pill health-pill--${p.cls}`}>
      <span className="health-dot" aria-hidden="true" />
      {p.label}
    </span>
  );
}

function boolText(value: boolean): string {
  return value ? "Yes" : "No";
}

function formatChecked(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString();
}

export default function InstanceDetailPage({ params }: { params: { id: string } }) {
  const { id } = params;
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [form, setForm] = useState<FormState | null>(null);
  const [errors, setErrors] = useState<FormErrors>({});
  const [health, setHealth] = useState<HealthView>({ status: "idle" });
  const [test, setTest] = useState<TestEdaState>({ status: "idle" });
  const [edaDialog, setEdaDialog] = useState<EdaDialog | null>(null);
  const [save, setSave] = useState<SaveState>({ status: "idle" });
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
    fetch(`/api/instances/${id}`, { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (res.status === 404) {
          if (active) setLoad({ status: "notfound" });
          return;
        }
        if (!res.ok) throw new Error(`registry returned HTTP ${res.status}`);
        const inst = (await res.json()) as Instance;
        if (active) {
          setForm(toForm(inst));
          setLoad({ status: "ready", clientRef: inst.clientRef });
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setLoad({ status: "error", message: err instanceof Error ? err.message : "failed to load" });
        }
      });
    return () => {
      active = false;
    };
  }, [id]);

  // Health is checked on demand. Reset to "not checked" when the viewed instance
  // changes so a previous result never lingers across ids.
  useEffect(() => {
    setHealth({ status: "idle" });
  }, [id]);

  async function checkHealth() {
    setHealth({ status: "checking" });
    try {
      const res = await fetch(`/api/instances/${id}/health`, { headers: { Accept: "application/json" } });
      const body = (await res.json().catch(() => null)) as HealthResponse | null;
      if (res.ok) {
        // 200 means reachable AND authenticated (route contract).
        setHealth({
          status: "healthy",
          reachable: Boolean(body?.reachable),
          authOk: Boolean(body?.authOk),
          latencyMs: body?.latencyMs,
          checkedAt: body?.checkedAt,
        });
      } else if (res.status === 502 && body) {
        // Reached the probe, but the instance is unreachable or auth failed.
        setHealth({
          status: "unhealthy",
          reachable: Boolean(body.reachable),
          authOk: Boolean(body.authOk),
          latencyMs: body.latencyMs,
          checkedAt: body.checkedAt,
          reason: body.error ?? (body.reachable ? "Authentication failed." : "Instance is unreachable."),
        });
      } else {
        // 404 (unknown id) or 500 (config error, e.g. tokenRef env var unset).
        setHealth({ status: "error", message: body?.error ?? `Check failed (HTTP ${res.status}).` });
      }
    } catch (err: unknown) {
      setHealth({ status: "error", message: err instanceof Error ? err.message : "Could not reach the control plane." });
    }
  }

  function field<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
    setErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    // Any edit clears a prior "saved"/"error" notice.
    setSave({ status: "idle" });
  }

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    const nextErrors = validate(form);
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      setSave({ status: "error", message: "Review the highlighted fields before saving." });
      return;
    }
    setSave({ status: "saving" });
    try {
      const res = await fetch(`/api/instances/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // Only the PATCH-allowed fields. clientRef (routing key) is not sent.
        body: JSON.stringify({
          name: form.name,
          apiBaseUrl: form.apiBaseUrl,
          webBaseUrl: form.webBaseUrl,
          projectId: Number(form.projectId),
          projectSlug: form.projectSlug,
          tokenRef: form.tokenRef,
          enabled: form.enabled,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `registry returned HTTP ${res.status}`);
      }
      const updated = (await res.json()) as Instance;
      setForm(toForm(updated));
      setSave({ status: "saved" });
    } catch (err: unknown) {
      setSave({ status: "error", message: err instanceof Error ? err.message : "save failed" });
    }
  }

  async function onTestEda() {
    if (!form) return;
    setTest({ status: "testing" });
    try {
      const result = await runTestEda(id);
      setTest({ status: "success", ...result });
      setEdaDialog({ instanceName: form.name || "Instance", ...result });
    } catch (err: unknown) {
      setTest({ status: "error", message: err instanceof Error ? err.message : "Test EDA failed." });
    }
  }

  return (
    <section className="page-shell detail-page">
      <header className="page-header page-header--detail">
        <div>
          <p className="back-link">
            <Link href="/">Back to dashboard</Link>
          </p>
          <p className="eyebrow">Edit Instance</p>
          <h1 className="page-title">{form?.name || "Instance settings"}</h1>
          <p className="page-subtitle">Tune routing, project metadata, access, and EDA readiness.</p>
        </div>
      </header>

      <div className="status-region" aria-live="polite">
        {load.status === "loading" && (
          <p className="status status--loading" role="status">
            Loading instance...
          </p>
        )}
        {load.status === "notfound" && (
          <p className="status status--empty" role="status">
            No instance found with id <code>{id}</code>.
          </p>
        )}
        {load.status === "error" && (
          <p className="status status--error" role="alert">
            Could not load instance: {load.message}
          </p>
        )}
      </div>

      {load.status === "ready" && form && (
        <form className="edit-form edit-form--wide" onSubmit={onSave} noValidate>
          <div className="form-card">
            <div className="form-card__header">
              <div>
                <h2 className="section-title">{form.name || "Instance"}</h2>
                <p className="section-kicker cell-mono">{load.clientRef}</p>
              </div>
              <div className="header-actions">
                <HealthStatusPill view={health} />
                <span className={`badge ${form.enabled ? "badge--on" : "badge--off"}`}>
                  {form.enabled ? "Enabled" : "Disabled"}
                </span>
              </div>
            </div>

            <section className="health-check" aria-labelledby="health-check-title">
              <div className="health-check__head">
                <div>
                  <span className="health-panel__label" id="health-check-title">
                    Instance health
                  </span>
                  <p className="health-check__hint">
                    Runs one authenticated Taiga API call through the registry. The token stays a reference — it is never
                    shown or requested here.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn--secondary btn--compact"
                  onClick={checkHealth}
                  disabled={health.status === "checking"}
                >
                  {health.status === "checking" ? "Checking…" : health.status === "idle" ? "Check health" : "Re-check"}
                </button>
              </div>

              <div className="health-readout" aria-live="polite">
                <div className="health-metric">
                  <span className="health-metric__label">Status</span>
                  <HealthStatusPill view={health} />
                </div>
                <div className="health-metric">
                  <span className="health-metric__label">Reachable</span>
                  <strong>
                    {health.status === "healthy" || health.status === "unhealthy" ? boolText(health.reachable) : "—"}
                  </strong>
                </div>
                <div className="health-metric">
                  <span className="health-metric__label">Authenticated</span>
                  <strong>
                    {health.status === "healthy" || health.status === "unhealthy" ? boolText(health.authOk) : "—"}
                  </strong>
                </div>
                <div className="health-metric">
                  <span className="health-metric__label">Latency</span>
                  <strong>
                    {(health.status === "healthy" || health.status === "unhealthy") && health.latencyMs !== undefined
                      ? `${health.latencyMs} ms`
                      : "—"}
                  </strong>
                </div>
                <div className="health-metric">
                  <span className="health-metric__label">Checked</span>
                  <strong>
                    {health.status === "healthy" || health.status === "unhealthy" ? formatChecked(health.checkedAt) : "—"}
                  </strong>
                </div>
              </div>

              {health.status === "idle" && (
                <p className="health-check__note" role="status">
                  Not checked yet. Run a check to probe this instance.
                </p>
              )}
              {health.status === "healthy" && (
                <p className="inline-note inline-note--ok" role="status">
                  Reachable and authenticated.
                </p>
              )}
              {health.status === "unhealthy" && (
                <p className="inline-note inline-note--error" role="status">
                  {health.reason}
                </p>
              )}
              {health.status === "error" && (
                <p className="inline-note inline-note--error" role="alert">
                  {health.message}
                </p>
              )}
            </section>

            <section className="form-section" aria-labelledby="edit-identity-section">
              <div className="form-section__header">
                <h3 id="edit-identity-section">Identity</h3>
                <p>Keep the display name friendly while preserving the immutable EDA routing key.</p>
              </div>
              <div className="form-grid">
                <div className="form-row">
                  <label className="form-label" htmlFor="f-name">
                    Name
                  </label>
                  <input
                    id="f-name"
                    className="form-input"
                    aria-invalid={Boolean(errors.name)}
                    aria-describedby={errors.name ? "f-name-error" : "f-name-hint"}
                    value={form.name}
                    onChange={(e) => field("name", e.target.value)}
                  />
                  <span id="f-name-hint" className="field-hint">
                    Visible label used on cards and status panels.
                  </span>
                  {errors.name && (
                    <span id="f-name-error" className="field-error">
                      {errors.name}
                    </span>
                  )}
                </div>

                <div className="form-row">
                  <label className="form-label" htmlFor="f-clientRef">
                    ClientRef
                  </label>
                  <input id="f-clientRef" className="form-input cell-mono" value={load.clientRef} readOnly disabled />
                  <span className="field-hint">Routing key EDA passes to /resolve. Not editable.</span>
                </div>
              </div>
            </section>

            <section className="form-section" aria-labelledby="edit-connection-section">
              <div className="form-section__header">
                <h3 id="edit-connection-section">Taiga connection</h3>
                <p>These values determine where the adapter sends API traffic and where users open Taiga.</p>
              </div>
              <div className="form-grid">
                <div className="form-row form-row--wide">
                  <label className="form-label" htmlFor="f-apiBaseUrl">
                    API Base URL
                  </label>
                  <input
                    id="f-apiBaseUrl"
                    className="form-input"
                    aria-invalid={Boolean(errors.apiBaseUrl)}
                    aria-describedby={errors.apiBaseUrl ? "f-apiBaseUrl-error" : "f-apiBaseUrl-hint"}
                    value={form.apiBaseUrl}
                    onChange={(e) => field("apiBaseUrl", e.target.value)}
                  />
                  <span id="f-apiBaseUrl-hint" className="field-hint">
                    Used by the Taiga adapter for authenticated API calls.
                  </span>
                  {errors.apiBaseUrl && (
                    <span id="f-apiBaseUrl-error" className="field-error">
                      {errors.apiBaseUrl}
                    </span>
                  )}
                </div>

                <div className="form-row form-row--wide">
                  <label className="form-label" htmlFor="f-webBaseUrl">
                    Web Base URL
                  </label>
                  <input
                    id="f-webBaseUrl"
                    className="form-input"
                    aria-invalid={Boolean(errors.webBaseUrl)}
                    aria-describedby={errors.webBaseUrl ? "f-webBaseUrl-error" : "f-webBaseUrl-hint"}
                    value={form.webBaseUrl}
                    onChange={(e) => field("webBaseUrl", e.target.value)}
                  />
                  <span id="f-webBaseUrl-hint" className="field-hint">
                    Browser base URL for generated Taiga links.
                  </span>
                  {errors.webBaseUrl && (
                    <span id="f-webBaseUrl-error" className="field-error">
                      {errors.webBaseUrl}
                    </span>
                  )}
                </div>

                <div className="form-row">
                  <label className="form-label" htmlFor="f-projectId">
                    Project ID
                  </label>
                  <input
                    id="f-projectId"
                    className="form-input"
                    type="number"
                    aria-invalid={Boolean(errors.projectId)}
                    aria-describedby={errors.projectId ? "f-projectId-error" : "f-projectId-hint"}
                    value={form.projectId}
                    onChange={(e) => field("projectId", e.target.value)}
                  />
                  <span id="f-projectId-hint" className="field-hint">
                    Numeric Taiga project identifier.
                  </span>
                  {errors.projectId && (
                    <span id="f-projectId-error" className="field-error">
                      {errors.projectId}
                    </span>
                  )}
                </div>

                <div className="form-row">
                  <label className="form-label" htmlFor="f-projectSlug">
                    Project Slug
                  </label>
                  <input
                    id="f-projectSlug"
                    className="form-input"
                    aria-invalid={Boolean(errors.projectSlug)}
                    aria-describedby={errors.projectSlug ? "f-projectSlug-error" : "f-projectSlug-hint"}
                    value={form.projectSlug}
                    onChange={(e) => field("projectSlug", e.target.value)}
                  />
                  <span id="f-projectSlug-hint" className="field-hint">
                    Used for readable labels and deep-link context.
                  </span>
                  {errors.projectSlug && (
                    <span id="f-projectSlug-error" className="field-error">
                      {errors.projectSlug}
                    </span>
                  )}
                </div>
              </div>
            </section>

            <section className="form-section" aria-labelledby="edit-access-section">
              <div className="form-section__header">
                <h3 id="edit-access-section">Access</h3>
                <p>Reference environment-backed credentials and control whether this instance resolves.</p>
              </div>
              <div className="form-grid">
                <div className="form-row form-row--wide">
                  <label className="form-label" htmlFor="f-tokenRef">
                    Token Ref
                  </label>
                  <input
                    id="f-tokenRef"
                    className="form-input cell-mono"
                    aria-invalid={Boolean(errors.tokenRef)}
                    aria-describedby={errors.tokenRef ? "f-tokenRef-error" : "f-tokenRef-hint"}
                    value={form.tokenRef}
                    placeholder="env:EDA_BOT_APP_TOKEN"
                    onChange={(e) => field("tokenRef", e.target.value)}
                  />
                  <span id="f-tokenRef-hint" className="field-hint">
                    Indirection only (<code>env:&lt;NAME&gt;</code>). Never paste the raw token here.
                  </span>
                  {errors.tokenRef && (
                    <span id="f-tokenRef-error" className="field-error">
                      {errors.tokenRef}
                    </span>
                  )}
                </div>

                <div className="toggle-row form-row--wide">
                  <input
                    id="f-enabled"
                    className="toggle-input"
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(e) => field("enabled", e.target.checked)}
                  />
                  <label className="toggle-label" htmlFor="f-enabled">
                    <span>
                      <span className="toggle-text">Enabled</span>
                      <span className="toggle-hint">Allow /resolve and EDA traffic for this instance.</span>
                    </span>
                    <span className="toggle-switch" aria-hidden="true">
                      <span className="toggle-knob" />
                    </span>
                  </label>
                </div>
              </div>
            </section>

            <div className="form-actions" aria-live="polite">
              <button type="submit" className="btn btn--primary" disabled={save.status === "saving"}>
                {save.status === "saving" ? "Saving..." : "Save changes"}
              </button>
              <button className="btn btn--secondary" type="button" disabled={test.status === "testing"} onClick={onTestEda}>
                {test.status === "testing" ? "Testing..." : "Test EDA"}
              </button>
              {save.status === "saved" && (
                <span className="save-note save-note--ok" role="status">
                  Saved.
                </span>
              )}
              {save.status === "error" && (
                <span className="save-note save-note--error" role="alert">
                  {save.message}
                </span>
              )}
              {test.status === "success" && (
                <span className="save-note save-note--ok" role="status">
                  {test.message}
                </span>
              )}
              {test.status === "error" && (
                <span className="save-note save-note--error" role="alert">
                  {test.message}
                </span>
              )}
            </div>
          </div>
        </form>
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
