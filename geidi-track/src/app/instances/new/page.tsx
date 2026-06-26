"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

// New-instance form state. projectId is a string for the <input>; coerced to a
// number on submit. tokenRef is an env:<NAME> indirection - never a raw token.
interface FormState {
  name: string;
  clientRef: string;
  apiBaseUrl: string;
  webBaseUrl: string;
  projectId: string;
  projectSlug: string;
  tokenRef: string;
  enabled: boolean;
}

const EMPTY: FormState = {
  name: "",
  clientRef: "",
  apiBaseUrl: "",
  webBaseUrl: "",
  projectId: "",
  projectSlug: "",
  tokenRef: "",
  enabled: true,
};

type FormErrors = Partial<Record<keyof FormState, string>>;

type SubmitState =
  | { status: "idle" }
  | { status: "submitting" }
  | { status: "error"; message: string };

const requiredLabels: Array<[keyof FormState, string]> = [
  ["name", "Name"],
  ["clientRef", "ClientRef"],
  ["apiBaseUrl", "API Base URL"],
  ["webBaseUrl", "Web Base URL"],
  ["projectId", "Project ID"],
  ["projectSlug", "Project Slug"],
  ["tokenRef", "Token Ref"],
];

function validate(form: FormState): FormErrors {
  const errors: FormErrors = {};
  for (const [key, label] of requiredLabels) {
    if (String(form[key]).trim() === "") errors[key] = `${label} is required.`;
  }
  if (form.projectId.trim() !== "" && Number.isNaN(Number(form.projectId))) {
    errors.projectId = "Project ID must be a number.";
  }
  if (form.tokenRef.trim() !== "" && !form.tokenRef.trim().startsWith("env:")) {
    errors.tokenRef = "Token Ref must be an env:<NAME> reference.";
  }
  return errors;
}

export default function NewInstancePage() {
  const router = useRouter();
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<FormErrors>({});
  const [submit, setSubmit] = useState<SubmitState>({ status: "idle" });

  function field<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setSubmit({ status: "idle" });
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();

    const nextErrors = validate(form);
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      setSubmit({ status: "error", message: "Review the highlighted fields before creating this instance." });
      return;
    }

    setSubmit({ status: "submitting" });
    try {
      const res = await fetch("/api/instances", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name.trim(),
          clientRef: form.clientRef.trim(),
          apiBaseUrl: form.apiBaseUrl.trim(),
          webBaseUrl: form.webBaseUrl.trim(),
          projectId: Number(form.projectId),
          projectSlug: form.projectSlug.trim(),
          tokenRef: form.tokenRef.trim(),
          enabled: form.enabled,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `registry returned HTTP ${res.status}`);
      }
      // Created - back to the list, refreshing so the new card is shown.
      router.push("/");
      router.refresh();
    } catch (err: unknown) {
      setSubmit({ status: "error", message: err instanceof Error ? err.message : "create failed" });
    }
  }

  return (
    <section className="page-shell detail-page">
      <header className="page-header page-header--detail">
        <div>
          <p className="back-link">
            <Link href="/">Back to dashboard</Link>
          </p>
          <p className="eyebrow">Register Instance</p>
          <h1 className="page-title">Add a Taiga instance</h1>
          <p className="page-subtitle">Store routing metadata and token references without exposing raw secrets.</p>
        </div>
      </header>

      <form className="edit-form edit-form--wide" onSubmit={onSubmit} noValidate>
        <div className="form-card">
          <div className="form-card__header">
            <div>
              <h2 className="section-title">Instance profile</h2>
              <p className="section-kicker">This is the name and routing key Geidi Track will show across the UI.</p>
            </div>
            <span className="badge badge--on">Enabled by default</span>
          </div>

          <section className="form-section" aria-labelledby="identity-section">
            <div className="form-section__header">
              <h3 id="identity-section">Identity</h3>
              <p>Use a clear display name and stable client reference for EDA resolution.</p>
            </div>
            <div className="form-grid">
              <div className="form-row">
                <label className="form-label" htmlFor="f-name">
                  Name
                </label>
                <input
                  id="f-name"
                  className="form-input"
                  required
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? "f-name-error" : "f-name-hint"}
                  placeholder="Local Taiga"
                  value={form.name}
                  onChange={(e) => field("name", e.target.value)}
                />
                <span id="f-name-hint" className="field-hint">
                  A short, human-readable label for this Taiga instance.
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
                <input
                  id="f-clientRef"
                  className="form-input cell-mono"
                  required
                  aria-invalid={Boolean(errors.clientRef)}
                  aria-describedby={errors.clientRef ? "f-clientRef-error" : "f-clientRef-hint"}
                  placeholder="local-taiga"
                  value={form.clientRef}
                  onChange={(e) => field("clientRef", e.target.value)}
                />
                <span id="f-clientRef-hint" className="field-hint">
                  Routing key EDA passes to /resolve. Must be unique.
                </span>
                {errors.clientRef && (
                  <span id="f-clientRef-error" className="field-error">
                    {errors.clientRef}
                  </span>
                )}
              </div>
            </div>
          </section>

          <section className="form-section" aria-labelledby="connection-section">
            <div className="form-section__header">
              <h3 id="connection-section">Taiga connection</h3>
              <p>Point Geidi Track at both the API and browser-facing project location.</p>
            </div>
            <div className="form-grid">
              <div className="form-row form-row--wide">
                <label className="form-label" htmlFor="f-apiBaseUrl">
                  API Base URL
                </label>
                <input
                  id="f-apiBaseUrl"
                  className="form-input"
                  required
                  aria-invalid={Boolean(errors.apiBaseUrl)}
                  aria-describedby={errors.apiBaseUrl ? "f-apiBaseUrl-error" : "f-apiBaseUrl-hint"}
                  placeholder="http://localhost:9000/api/v1"
                  value={form.apiBaseUrl}
                  onChange={(e) => field("apiBaseUrl", e.target.value)}
                />
                <span id="f-apiBaseUrl-hint" className="field-hint">
                  The Taiga REST API base URL used by the adapter.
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
                  required
                  aria-invalid={Boolean(errors.webBaseUrl)}
                  aria-describedby={errors.webBaseUrl ? "f-webBaseUrl-error" : "f-webBaseUrl-hint"}
                  placeholder="http://localhost:9000"
                  value={form.webBaseUrl}
                  onChange={(e) => field("webBaseUrl", e.target.value)}
                />
                <span id="f-webBaseUrl-hint" className="field-hint">
                  The browser URL used when opening Taiga links.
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
                  required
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
                  required
                  aria-invalid={Boolean(errors.projectSlug)}
                  aria-describedby={errors.projectSlug ? "f-projectSlug-error" : "f-projectSlug-hint"}
                  placeholder="team/project"
                  value={form.projectSlug}
                  onChange={(e) => field("projectSlug", e.target.value)}
                />
                <span id="f-projectSlug-hint" className="field-hint">
                  Human-readable project slug for links and labels.
                </span>
                {errors.projectSlug && (
                  <span id="f-projectSlug-error" className="field-error">
                    {errors.projectSlug}
                  </span>
                )}
              </div>
            </div>
          </section>

          <section className="form-section" aria-labelledby="security-section">
            <div className="form-section__header">
              <h3 id="security-section">Access</h3>
              <p>Keep secrets outside the registry by referencing an environment variable.</p>
            </div>
            <div className="form-grid">
              <div className="form-row form-row--wide">
                <label className="form-label" htmlFor="f-tokenRef">
                  Token Ref
                </label>
                <input
                  id="f-tokenRef"
                  className="form-input cell-mono"
                  required
                  aria-invalid={Boolean(errors.tokenRef)}
                  aria-describedby={errors.tokenRef ? "f-tokenRef-error" : "f-tokenRef-hint"}
                  placeholder="env:EDA_BOT_APP_TOKEN"
                  value={form.tokenRef}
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
                    <span className="toggle-hint">Allow this instance to resolve and receive EDA traffic.</span>
                  </span>
                  <span className="toggle-switch" aria-hidden="true">
                    <span className="toggle-knob" />
                  </span>
                </label>
              </div>
            </div>
          </section>

          <div className="form-actions" aria-live="polite">
            <button type="submit" className="btn btn--primary" disabled={submit.status === "submitting"}>
              {submit.status === "submitting" ? "Creating..." : "Create instance"}
            </button>
            <Link className="btn btn--secondary" href="/">
              Cancel
            </Link>
            {submit.status === "error" && (
              <span className="save-note save-note--error" role="alert">
                {submit.message}
              </span>
            )}
          </div>
        </div>
      </form>
    </section>
  );
}
