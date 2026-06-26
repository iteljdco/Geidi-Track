import Link from "next/link";
import ProvisionLocalButton from "@/components/ProvisionLocalButton";

const provisioningBars = [28, 42, 64, 48, 72, 58, 82, 68];

const alerts = [
  { tone: "warning", label: "Planned", text: "Provisioning beyond Add client (suspend, offboard, upgrade) is staged" },
  { tone: "warning", label: "Planned", text: "Billing and plan hooks land with the cloud control plane" },
];

// Event log is not wired yet — these label the kinds of events it will capture,
// not real history. Kept honest rather than faked with timestamps.
const auditLogs = [
  ["Registry", "Instance created, edited, or disabled"],
  ["Health", "Authenticated Taiga probe result"],
  ["EDA", "Test ticket triggered through the adapter"],
];

const moduleRows = [
  ["Fleet Registry", "Active", "Source of truth for client and instance coordinates"],
  ["Provisioning", "Manual v1", "Add client is live; suspend/offboard/upgrade are staged"],
  ["Billing & Plans", "Planned", "Usage and invoice hooks pending backend implementation"],
  ["Credentials", "Refs only", "Token references are surfaced without raw secrets"],
];

export default function AdminDashboardPage() {
  return (
    <section className="page-shell admin-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">Admin</h1>
          <p className="page-subtitle">
            Where fleet operations will live. The registry and health checks are live today; provisioning, plans, and the
            event log are mapped out below and ship with the cloud control plane.
          </p>
        </div>
        <Link className="btn btn--secondary" href="/">
          Control Plane
        </Link>
      </header>

      <section className="metric-grid" aria-label="Admin metrics">
        <article className="stat-card">
          <span className="stat-icon stat-icon--instances" aria-hidden="true" />
          <div>
            <strong>CP</strong>
            <span>Admin UI</span>
          </div>
        </article>
        <article className="stat-card">
          <span className="stat-icon stat-icon--users" aria-hidden="true" />
          <div>
            <strong>4</strong>
            <span>Operator Actions</span>
          </div>
        </article>
        <article className="stat-card">
          <span className="stat-icon stat-icon--tickets" aria-hidden="true" />
          <div>
            <strong>API</strong>
            <span>Programmatic Surface</span>
          </div>
        </article>
        <article className="stat-card">
          <span className="stat-icon stat-icon--alerts" aria-hidden="true" />
          <div>
            <strong>2</strong>
            <span>Fleet Alerts</span>
          </div>
        </article>
      </section>

      <section className="panel panel--wide provision-panel" aria-labelledby="provision-title">
        <div className="panel-header">
          <h2 id="provision-title">Local Provisioning</h2>
          <span>New isolated client instance</span>
        </div>
        <ProvisionLocalButton />
      </section>

      <section className="admin-grid">
        <article className="panel panel--wide">
          <div className="panel-header">
            <h2>Fleet Operations</h2>
            <span>Provisioning and lifecycle</span>
          </div>
          <div className="activity-layout">
            <div className="bar-chart" aria-label="Provisioning activity">
              {provisioningBars.map((height, index) => (
                <span key={index} style={{ height: `${height}%` }} />
              ))}
            </div>
            <div className="ticket-list">
              <div className="ticket-row">
                <span>ADD</span>
                <div>
                  <strong>Add client</strong>
                  <small>Registry write and health check</small>
                </div>
              </div>
              <div className="ticket-row ticket-row--warm">
                <span>UPG</span>
                <div>
                  <strong>Upgrade wave</strong>
                  <small>Canary to fleet rollout</small>
                </div>
              </div>
              <div className="ticket-row ticket-row--danger">
                <span>OFF</span>
                <div>
                  <strong>Offboard</strong>
                  <small>Export, retention, archive</small>
                </div>
              </div>
            </div>
            <div className="quick-actions">
              <Link href="/instances/new">Add Client</Link>
              <Link href="/">Control Plane</Link>
              <Link href="/analytics">Fleet Analytics</Link>
            </div>
          </div>
        </article>

        <article className="panel">
          <div className="panel-header">
            <h2>Control Plane Modules</h2>
          </div>
          <div className="soft-table soft-table--modules" role="table" aria-label="Control Plane modules">
            <div className="soft-table__row soft-table__row--head" role="row">
              <span role="columnheader">Module</span>
              <span role="columnheader">State</span>
              <span role="columnheader">Operator note</span>
            </div>
            {moduleRows.map(([module, state, note]) => (
              <div className="soft-table__row" role="row" key={module}>
                <span role="cell">{module}</span>
                <span role="cell">{state}</span>
                <span role="cell">{note}</span>
              </div>
            ))}
          </div>
        </article>
      </section>

      <section className="admin-bottom-grid">
        <article className="panel">
          <div className="panel-header">
            <h2>Fleet Alerts</h2>
          </div>
          <div className="alert-list">
            {alerts.map((alert) => (
              <div className={`alert-row alert-row--${alert.tone}`} key={alert.text}>
                <span aria-hidden="true" />
                <p>{alert.text}</p>
                <strong>{alert.label}</strong>
              </div>
            ))}
          </div>
        </article>

        <article className="panel">
          <div className="panel-header">
            <h2>Event Log</h2>
            <span>Not wired yet</span>
          </div>
          <div className="audit-list">
            {auditLogs.map(([tag, message]) => (
              <div className="audit-row" key={`${tag}-${message}`}>
                <span className="audit-tag">{tag}</span>
                <span>{message}</span>
              </div>
            ))}
          </div>
        </article>
      </section>
    </section>
  );
}
