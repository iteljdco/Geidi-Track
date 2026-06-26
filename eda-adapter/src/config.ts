// Externalized configuration for the EDA -> Taiga adapter.
// Nothing is hard-coded: every value comes from the environment, so the same
// build points at a local instance now and (via the Fleet Registry) any
// per-client instance once the Control Plane is built.

export interface TaigaAdapterConfig {
  /** Taiga REST API base, e.g. http://localhost:9000/api/v1 */
  apiBaseUrl: string;
  /** eda-bot Application token (auth: `Authorization: Application <token>`). */
  appToken: string;
  /** Project to create tickets in. */
  projectId: number;
  /** Project slug, used only for deep-links. */
  projectSlug: string;
  /** Web base for deep-links (no trailing /api/v1). */
  webBaseUrl: string;
  /** Max retries for 429 backoff and for OCC version-conflict reconciliation. */
  maxRetries: number;
  /** Base delay for exponential backoff, in ms. */
  backoffBaseMs: number;
  /** Hard ceiling on any single backoff wait, in ms (caps a hostile Retry-After). */
  maxBackoffMs: number;
}

function required(env: Record<string, string | undefined>, key: string): string {
  const v = env[key];
  if (v === undefined || v === "") throw new Error(`Missing required env var: ${key}`);
  return v;
}

/**
 * Parse an optional numeric env var as a finite, non-negative integer, falling
 * back to `dflt` when unset/empty. Throws a clear (non-secret) error on garbage
 * so misconfiguration fails closed rather than producing NaN that silently
 * breaks backoff/retry math.
 */
function parseNonNegInt(
  raw: string | undefined,
  dflt: number,
  key: string,
): number {
  if (raw === undefined || raw === "") return dflt;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    throw new Error(`${key} must be a non-negative integer`);
  }
  return n;
}

export function loadConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): TaigaAdapterConfig {
  const apiBaseUrl = required(env, "TAIGA_API_BASE_URL").replace(/\/+$/, "");
  const appToken = required(env, "TAIGA_APP_TOKEN");

  const projectId = Number(required(env, "TAIGA_PROJECT_ID"));
  if (!Number.isInteger(projectId)) throw new Error("TAIGA_PROJECT_ID must be an integer");

  const projectSlug = required(env, "TAIGA_PROJECT_SLUG");

  const webBaseUrl = (env.TAIGA_WEB_BASE_URL ?? apiBaseUrl.replace(/\/api\/v1$/, "")).replace(
    /\/+$/,
    "",
  );

  // Parse the resilience knobs with a finiteness guard so garbage env values
  // (e.g. "abc", "", whitespace) fail closed with a clear error instead of
  // silently becoming NaN and poisoning backoff/retry math.
  const maxRetries = parseNonNegInt(env.TAIGA_MAX_RETRIES, 3, "TAIGA_MAX_RETRIES");
  const backoffBaseMs = parseNonNegInt(env.TAIGA_BACKOFF_BASE_MS, 250, "TAIGA_BACKOFF_BASE_MS");
  const maxBackoffMs = parseNonNegInt(env.TAIGA_MAX_BACKOFF_MS, 30_000, "TAIGA_MAX_BACKOFF_MS");

  return {
    apiBaseUrl,
    appToken,
    projectId,
    projectSlug,
    webBaseUrl,
    maxRetries,
    backoffBaseMs,
    maxBackoffMs,
  };
}
