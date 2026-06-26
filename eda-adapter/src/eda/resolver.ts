import { loadConfigFromEnv, type TaigaAdapterConfig } from "../index.ts";

/**
 * Resolves a client reference to the coordinates + credentials of its Taiga
 * instance. This is the seam the GEIDI Control Plane plugs into later.
 */
export interface InstanceResolver {
  resolve(clientRef: string): Promise<TaigaAdapterConfig>;
}

/**
 * Phase-0 resolver: a single statically-configured instance read from the
 * environment (the Sentinel-cleared token handling — token only via env,
 * never logged). `clientRef` is validated but not used for routing yet.
 *
 * When the Control Plane lands this is swapped for a registry lookup
 * (`GET {CP}/api/resolve?client_ref=…` → `{ base_url, project_slug,
 * bot_token_ref }`, then exchange the token reference via the secrets manager,
 * DESIGN §4.2). The TicketSink above is unchanged by that swap.
 */
export class StaticConfigResolver implements InstanceResolver {
  constructor(private readonly env: Record<string, string | undefined> = process.env) {}

  async resolve(clientRef: string): Promise<TaigaAdapterConfig> {
    if (!clientRef || !clientRef.trim()) {
      throw new Error("resolve: clientRef is required");
    }
    return loadConfigFromEnv(this.env);
  }
}
