"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const navItems = [
  { label: "Instances", href: "/", match: (p: string) => p === "/" || p.startsWith("/instances") },
  { label: "Analytics", href: "/analytics", match: (p: string) => p.startsWith("/analytics") },
  { label: "Settings", href: "/settings", match: (p: string) => p.startsWith("/settings") },
  { label: "Admin", href: "/admin", match: (p: string) => p.startsWith("/admin") },
] as const;

export default function AppHeader() {
  const pathname = usePathname();

  return (
    <header className="topbar">
      <Link className="topbar-brand" href="/" aria-label="Geidi control plane">
        <span className="topbar-mark" aria-hidden="true">
          G
        </span>
        <span className="topbar-name">
          <b>Geidi</b> <span>Track</span>
        </span>
      </Link>

      <nav className="topbar-nav" aria-label="Primary navigation">
        {navItems.map((item) => {
          const active = item.match(pathname);
          return (
            <Link
              key={item.label}
              className={`topbar-link ${active ? "topbar-link--active" : ""}`}
              href={item.href}
              aria-current={active ? "page" : undefined}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>

      <div className="topbar-user" aria-label="Signed in operator">
        <span className="topbar-env" title="Local control plane — localhost only">
          <span className="topbar-env__dot" aria-hidden="true" />
          Local <code>localhost</code>
        </span>
        <span className="topbar-user__avatar" aria-hidden="true">
          K
        </span>
      </div>
    </header>
  );
}
