import Link from "next/link";

export const metadata = {
  title: "Analytics - Geidi Track",
};

// Planned surface. Honest placeholder so the nav item lands somewhere real
// instead of dead-ending — analytics ship with the cloud control plane.
const planned = [
  ["Health history", "Uptime & latency", "Trend of reachable + authenticated probes per instance over time."],
  ["EDA throughput", "Tickets filed", "Volume of EDA → Taiga tickets, dedupe rate, and time-to-file."],
  ["Coverage", "Fleet rollup", "Enabled vs disabled instances and routing coverage at a glance."],
];

export default function AnalyticsPage() {
  return (
    <section className="page-shell">
      <header className="page-header">
        <div>
          <p className="eyebrow">Planned</p>
          <h1 className="page-title">Fleet Analytics</h1>
          <p className="page-subtitle">
            Usage, health trends, and EDA throughput across your Taiga instances will surface here. The data the charts
            need — health probes and test tickets — is already flowing through the Control Plane today.
          </p>
        </div>
        <Link className="btn btn--secondary" href="/">
          Back to Control Plane
        </Link>
      </header>

      <section className="cp-module-grid" aria-label="Planned analytics">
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
