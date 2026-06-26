# Geidi Track — local MVP design

- **Date:** 2026-06-24
- **Status:** Approved (design); pre-implementation
- **Scope owner:** Rey

## 1. Context & goal

The EDA→Taiga adapter (`@geidi/eda-taiga-adapter`) is built and Sentinel-cleared.
It resolves its target instance via a pluggable `InstanceResolver`; today that is
`StaticConfigResolver` (reads one instance from env). DESIGN.md always intended
that to "collapse into the registry" once a Control Plane exists.

This MVP builds the smallest slice of that Control Plane, **locally**: a registry
that stores one Taiga instance, a `resolve` endpoint EDA can call, an instance
health check, a minimal operator Admin UI, and a button to trigger/test the
EDA→Taiga ticket flow end-to-end. It is the seed of the full CP (task #12), not a
throwaway — built in the design's stated CP stack (Next.js, DESIGN §3.2.3).

## 2. Scope

**In scope (exactly this — no more):**
1. Registry storing **one** Taiga instance.
2. `resolve` endpoint returning the instance's URL/project config for EDA.
3. Instance **health check** including **≥1 authenticated Taiga API call**.
4. Minimal **Admin UI** (list + detail/register, health badge, test button).
5. **Test EDA → Taiga** ticket flow (sample event → issue → deep link).
6. Reuse the cleared adapter; store **only `tokenRef`, never the token**.

**Out of scope (do NOT build now — these remain task #12):**
- Cloud, DNS, TLS, deployment.
- Billing, provisioning orchestration, monitoring dashboards.
- Multi-instance / fleet support.
- Operator authentication / RBAC.
- The full DESIGN §4 schema (clients/instances/db_clusters/fleet_events).

## 3. Architecture

- **Next.js app** (App Router) at `C:\itel\geidi-track\`.
- **Prisma + SQLite** (`prisma/dev.db`, gitignored) for the registry.
- A **workspace** links `geidi-track` to `eda-adapter` so the app imports the
  adapter package. The adapter's TS source uses `.ts` import specifiers, so the
  app consumes it via `transpilePackages: ["@geidi/eda-taiga-adapter"]` (or a
  small adapter build) — **no logic change to the cleared adapter**.
- The app uses the adapter for: **health** (authenticated Taiga call) and the
  **EDA test** (run a sample event through `TaigaTicketSink`).

## 4. Data model (Prisma, SQLite)

```prisma
model Instance {
  id           String   @id @default(cuid())
  clientRef    String   @unique          // routing key EDA passes to /resolve
  name         String
  apiBaseUrl   String                     // e.g. http://localhost:9000/api/v1
  projectId    Int
  projectSlug  String
  webBaseUrl   String                     // for deep-links
  tokenRef     String                     // indirection, e.g. "env:EDA_BOT_APP_TOKEN"
  enabled      Boolean  @default(true)
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
}
```

No raw token column. The MVP holds exactly one row.

## 5. Secret handling (the load-bearing rule)

- `tokenRef` is an indirection. Supported scheme for the MVP: **`env:<NAME>`**.
- `resolveSecret(ref)` reads `process.env[NAME]`; throws a non-secret error if
  the var is unset. It is the ONLY place a token is materialized.
- **The token is never written to SQLite and never returned in any HTTP
  response.** `/resolve` returns the `tokenRef`, not the value.
- Both sides dereference from their **own** environment: the CP server for
  health checks; the EDA adapter (via `RegistryResolver`) for Taiga calls.
- Reuses the adapter's Sentinel-cleared token handling
  (`Authorization: Application <token>`, never logged).

## 6. API routes

All localhost-only; JSON. Non-secret errors only.

| Method/Path | Purpose | Response |
|---|---|---|
| `GET /api/instances` | List registered instances | `Instance[]` (no token) |
| `POST /api/instances` | Register the instance | created `Instance` |
| `GET /api/instances/:id` | Read one | `Instance` |
| `PATCH /api/instances/:id` | Edit config/`tokenRef`/`enabled` | updated `Instance` |
| `GET /api/resolve?clientRef=` | **EDA resolver target** | `{ apiBaseUrl, projectId, projectSlug, webBaseUrl, tokenRef }` — **no token** |
| `GET /api/instances/:id/health` | Health (see §7) | `{ reachable, authOk, authedUser, latencyMs, checkedAt, error? }` |
| `POST /api/instances/:id/test-eda` | Trigger test flow (§8) | `{ ref, deepLink, externalId }` |

`/api/resolve` 404s on unknown/`disabled` `clientRef` — **never** falls back to a
default instance (carries the Sentinel multi-client pre-condition forward even
though the MVP has one instance).

## 7. Health check (must include an authenticated call)

`GET /api/instances/:id/health` performs, server-side, dereferencing `tokenRef`
from the CP env:
1. **Reachable:** `GET {apiBaseUrl}/` → expect HTTP 200 (records `latencyMs`).
2. **Authenticated (REQUIRED):** `GET {apiBaseUrl}/users/me` with
   `Authorization: Application <token>` → expect 200 + an `is_active` user;
   `authOk=true` and `authedUser=<username>` only then.

`authOk` is the load-bearing signal — a reachable-but-unauthenticated instance is
reported **unhealthy**. Implemented by reusing the adapter (a small
`getAuthenticatedUser()` helper or an existing read that requires auth).

## 8. Test EDA → Taiga flow

`POST /api/instances/:id/test-eda`:
1. Build a sample `ClassifiedEmailEvent` (clientRef = the instance's, a unique
   `messageId`, sample subject/body/priority/severity).
2. Resolve config from the registry; build a resolver that yields a
   `TaigaAdapterConfig` (token via `resolveSecret`).
3. Run it through the cleared `TaigaTicketSink.createTicket` (full mapping +
   dedupe + deep-link).
4. Return `{ ref, deepLink, externalId }`. Idempotent per `messageId` (the
   adapter dedupes), so re-clicking does not spawn duplicates.

## 9. Admin UI (minimal, 2 pages)

- **`/` Instances list:** the one instance with config (URL, project, `tokenRef`
  — never the token), a **health badge** (green/red + latency + authed user),
  last-checked time.
- **`/instances/:id` Detail:** register/edit form; **"Check health"** button
  (calls health API); **"Test EDA ticket"** button (calls test-eda, shows the
  returned deep link as a clickable URL).

No styling system beyond minimal/legible; no auth; not exposed beyond localhost.

## 10. Adapter integration

- Add **`RegistryResolver implements InstanceResolver`** to `eda-adapter`
  (`src/eda/`): given a CP base URL + `clientRef`, it `GET /api/resolve`, then
  `resolveSecret(tokenRef)` from its own env, returning a `TaigaAdapterConfig`.
  This is the design's "collapse into the registry" and is additive — it does
  not change `StaticConfigResolver` or any cleared logic.
- The CP app reuses `TaigaAdapter` (health) and `TaigaTicketSink` (test).

## 11. Security posture (local MVP)

- No operator auth; **bind to localhost only**.
- Token only ever in env (gitignored); never in DB, HTTP, or logs.
- SQLite file gitignored.
- `/resolve` never returns a default instance on unknown `clientRef`.
- Real auth + a true secrets-manager `tokenRef` scheme are deferred to the cloud CP.

## 12. Testing

- **Unit:** registry CRUD; `resolveSecret` (hit/miss); `/resolve` shape +
  unknown-ref 404; `RegistryResolver` builds the right config; health logic maps
  reachable/authOk correctly (mocked fetch).
- **Integration (CI-safe skip when Taiga + token absent):** seed the local
  instance → `health` returns `authOk=true` with the bot user → `test-eda`
  creates a ticket and returns a deep link, against the running local Taiga.
- Existing `eda-adapter` suites must stay green.

## 13. Definition of done

Local `geidi-track` app runs; the one instance is registered; the Admin UI shows
a green health badge backed by a real authenticated Taiga call; clicking "Test
EDA ticket" creates a Taiga issue and shows its deep link; `/api/resolve` returns
the config (no token); the adapter can resolve via `RegistryResolver`; tests pass
and CI-safe-skip without Taiga; no token in DB/HTTP/logs; local Taiga + adapter
untouched.
