import type { TicketSink } from "./port.ts";
import { StaticConfigResolver } from "./resolver.ts";
import { TaigaTicketSink } from "./taiga-binding.ts";

function flagEnabled(v: string | undefined): boolean {
  return v === "1" || v?.toLowerCase() === "true";
}

/**
 * Feature-flagged binding selection. Returns the active EDA ticket sink, or
 * `null` when the Taiga binding is disabled (the default — fail-safe off).
 *
 * `EDA_TAIGA_ENABLED=true` turns it on. This is the seam where the other
 * bindings (Plane/Xero/Teams/webhook) plug in; EDA picks the binding(s) by
 * config rather than hard-wiring Taiga.
 */
export function getActiveTicketSink(
  env: Record<string, string | undefined> = process.env,
): TicketSink | null {
  if (!flagEnabled(env.EDA_TAIGA_ENABLED)) return null;
  return new TaigaTicketSink(new StaticConfigResolver(env));
}
