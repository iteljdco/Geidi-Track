import type { TaigaAdapterConfig } from "../config.ts";
import type { InstanceResolver } from "./resolver.ts";

/** Dereference a tokenRef indirection. MVP supports only the `env:<NAME>` scheme. */
export function resolveSecret(
  ref: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const idx = ref.indexOf(":");
  const scheme = idx === -1 ? ref : ref.slice(0, idx);
  const name = idx === -1 ? "" : ref.slice(idx + 1);
  if (scheme !== "env" || !name) {
    throw new Error(`Unsupported tokenRef scheme '${scheme}' (expected env:<NAME>)`);
  }
  const value = env[name];
  if (!value) throw new Error(`tokenRef env var not set: ${name}`);
  return value;
}

export interface ResolveResponse {
  apiBaseUrl: string;
  projectId: number;
  projectSlug: string;
  webBaseUrl: string;
  tokenRef: string;
}

/**
 * Resolves an instance via the Geidi Track registry (`GET {cpBaseUrl}/api/resolve`).
 * Additive — does NOT change StaticConfigResolver. The token is dereferenced from
 * THIS process's env via resolveSecret(tokenRef); it never transits the registry.
 */
export class RegistryResolver implements InstanceResolver {
  constructor(
    private readonly cpBaseUrl: string,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  async resolve(clientRef: string): Promise<TaigaAdapterConfig> {
    if (!clientRef || !clientRef.trim()) throw new Error("resolve: clientRef is required");
    const url = `${this.cpBaseUrl.replace(/\/+$/, "")}/api/resolve?clientRef=${encodeURIComponent(clientRef)}`;
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (res.status === 404) throw new Error(`resolve: unknown or disabled clientRef '${clientRef}'`);
    if (!res.ok) throw new Error(`resolve: registry returned HTTP ${res.status}`);
    const r = (await res.json()) as ResolveResponse;
    return {
      apiBaseUrl: r.apiBaseUrl.replace(/\/+$/, ""),
      appToken: resolveSecret(r.tokenRef, this.env),
      projectId: r.projectId,
      projectSlug: r.projectSlug,
      webBaseUrl: r.webBaseUrl.replace(/\/+$/, ""),
      maxRetries: 3,
      backoffBaseMs: 250,
      maxBackoffMs: 30_000,
    };
  }
}
