import Link from "next/link";

export const metadata = {
  title: "Settings - Geidi Track",
};

// Planned surface. Honest placeholder so the nav item lands somewhere real.
// Instance config is editable today from each instance's detail page.
const planned = [
  ["Operator", "Preferences", "Display name, default project, and notification routing for operators."],
  ["Credentials", "Token references", "Manage env-backed tokenRef indirections — never raw secrets."],
  ["CP API", "Programmatic access", "API keys and scopes for the Control Plane REST surface."],
];

export default function SettingsPage() {
  return (
    <section className="page-shell">
      <header className="page-header">
        <div>
          <p className="eyebrow">Planned</p>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Operator preferences and Control Plane credentials will live here. For now, each instance&apos;s config —
            URLs, project, tokenRef, and enabled state — is edited from its{" "}
            <Link href="/">detail page</Link>.
          </p>
        </div>
        <Link className="btn btn--secondary" href="/">
          Back to Control Plane
        </Link>
      </header>

      <section className="cp-module-grid" aria-label="Planned settings">
        {planned.map(([label, title, body]) => (
          <article className="module-card" key={label}>
            <span className="module-card__label">{label}</span>
            <h2>{title}</h2>
            <p>{body}</p>
            <strong>Planned</strong>
          </article>
        ))}
      </section>
    </section>
  );
}
