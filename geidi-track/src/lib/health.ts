// C:\itel\geidi-track\src\lib\health.ts
//
// Instance health check. Resolves the instance THROUGH the registry via the
// adapter's RegistryResolver (clientRef -> GET /api/resolve -> tokenRef ->
// dereferenced token), then performs exactly ONE authenticated adapter call,
// listStatuses(), to determine reachability and auth. No new adapter methods.
import { TaigaAdapter, TaigaError } from "@geidi/eda-taiga-adapter";
import { RegistryResolver } from "@geidi/eda-taiga-adapter/eda";
import { getInstance } from "./registry";

export interface HealthResult {
  reachable: boolean;
  authOk: boolean;
  latencyMs: number;
  checkedAt: string;
  error?: string;
}

export type HealthOutcome =
  | { kind: "not_found" }
  | { kind: "config_error"; error: string }
  | { kind: "probed"; result: HealthResult };

// The CP's own base URL — RegistryResolver calls back into GET /api/resolve.
function cpBaseUrl(): string {
  const fromEnv = process.env.GEIDI_CP_BASE_URL?.replace(/\/+$/, "");
  return fromEnv && fromEnv.length > 0 ? fromEnv : "http://127.0.0.1:3000";
}

export async function checkInstanceHealth(id: string): Promise<HealthOutcome> {
  const inst = await getInstance(id);
  if (!inst) return { kind: "not_found" };

  const checkedAt = new Date().toISOString();

  // Resolve config through the registry. resolveSecret (inside the resolver)
  // dereferences tokenRef from THIS process's env; the raw token never leaves it.
  let config;
  try {
    config = await new RegistryResolver(cpBaseUrl()).resolve(inst.clientRef);
  } catch (err) {
    return { kind: "config_error", error: err instanceof Error ? err.message : "resolve failed" };
  }

  const adapter = new TaigaAdapter(config);
  const start = Date.now();
  try {
    await adapter.listStatuses();
    return { kind: "probed", result: { reachable: true, authOk: true, latencyMs: Date.now() - start, checkedAt } };
  } catch (err) {
    const latencyMs = Date.now() - start;
    if (err instanceof TaigaError) {
      // We got an HTTP response, just not a 200 — reachable, but auth/permission failed.
      return {
        kind: "probed",
        result: { reachable: true, authOk: false, latencyMs, checkedAt, error: `auth failed (HTTP ${err.status})` },
      };
    }
    // fetch itself threw (DNS/connection refused/timeout) — could not reach the instance.
    return {
      kind: "probed",
      result: { reachable: false, authOk: false, latencyMs, checkedAt, error: "unreachable" },
    };
  }
}
