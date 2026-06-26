import type { ReactNode } from "react";
import AppHeader from "./AppHeader";
import "./globals.css";

export const metadata = {
  title: "Geidi Track - Control Plane",
  description: "Local registry for Taiga instances",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <div className="app-frame">
          <AppHeader />
          <main className="app-main">{children}</main>
        </div>
      </body>
    </html>
  );
}
