# Geidi Track — local Control Plane MVP

The smallest usable slice of the Geidi Control Plane, run locally. It is a
registry of Taiga instances that the EDA → Taiga adapter resolves against. For
each registered instance it can:

- resolve routing + config for EDA (`GET /api/resolve`) — **tokenRef only, never the token**,
- run a real authenticated **health check** against Taiga,
- file a sample **Test EDA → Taiga** ticket through the cleared adapter (idempotent).

It stores **only a `tokenRef`** (an `env:<NAME>` indirection); the raw token lives
in the environment and is never written to the database, returned over HTTP, or
logged. The app binds to localhost only.

---

## Prerequisites

- **Node 18+** and npm.
- **Docker** (for the local Taiga stack).
- The **eda-bot Application token**, already present in the Taiga stack secret
  file at `taiga-platform/docker/.env` as `EDA_BOT_APP_TOKEN`.

---

## 1. Start Taiga

The local Taiga stack lives in `taiga-platform/docker` (full instructions in
`taiga-platform/README.md`).

```bash
cd taiga-platform/docker
docker compose up -d
```

- UI / API: **http://localhost:9000**
- Confirm it's up:

```bash
curl http://localhost:9000/api/v1/      # → 200 with the API root
```

The demo files tickets into the proven **`intake-1`** project (project id `2`).

## 2. Start Geidi Track

Create `geidi-track/.env.local` (gitignored). Copy the bot token out of
`taiga-platform/docker/.env`:

```ini
DATABASE_URL="file:./dev.db"
GEIDI_CP_BASE_URL=http://127.0.0.1:3000
EDA_BOT_APP_TOKEN=<paste EDA_BOT_APP_TOKEN from taiga-platform/docker/.env>
```

Install, create the SQLite registry, and run the dev server:

```bash
cd geidi-track
npm install
npm run db:generate     # prisma generate
npm run db:push         # creates dev.db + the Instance table
npm run dev             # http://127.0.0.1:3000
```

Open **http://127.0.0.1:3000** — the Control Plane dashboard. With an empty
registry it shows the "Register your first Taiga instance" empty state.

## 3. Register the local instance

**In the UI:** click **Add Client**, fill the form, **Create instance**.

**Or via the API:**

```bash
curl -X POST http://127.0.0.1:3000/api/instances \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "Local Taiga",
    "clientRef": "local-taiga",
    "apiBaseUrl": "http://localhost:9000/api/v1",
    "webBaseUrl": "http://localhost:9000",
    "projectId": 2,
    "projectSlug": "intake-1",
    "tokenRef": "env:EDA_BOT_APP_TOKEN",
    "enabled": true
  }'
```

Registered instance details:

| Field | Value | Notes |
|---|---|---|
| name | `Local Taiga` | display label |
| clientRef | `local-taiga` | routing key EDA passes to `/resolve` (unique) |
| apiBaseUrl | `http://localhost:9000/api/v1` | Taiga REST API |
| webBaseUrl | `http://localhost:9000` | base for deep-links |
| projectId / projectSlug | `2` / `intake-1` | target project |
| tokenRef | `env:EDA_BOT_APP_TOKEN` | **indirection only** — dereferenced from the server's env |
| enabled | `true` | a disabled instance 404s on `/resolve` |

> The token value is **never** sent in the request and **never** stored — only
> the `env:` reference. POST/PATCH reject a raw `token`/`appToken` field (400),
> and `tokenRef` must start with `env:`.

After registering, the dashboard lists the instance. Open it at
**`/instances/<id>`** (click the instance name, or copy the id from
`GET /api/instances`).

## 4. Check health

**In the UI:** on the instance detail page, click **Check health**. The readout
shows **Status / Reachable / Authenticated / Latency / Checked**.

**Or via the API:**

```bash
curl http://127.0.0.1:3000/api/instances/<id>/health
```

Expected when Taiga is up and the token is valid (**HTTP 200**):

```json
{ "reachable": true, "authOk": true, "latencyMs": 1, "checkedAt": "2026-06-25T06:05:12.077Z" }
```

What the check does: resolves the instance through the registry (`/api/resolve`),
dereferences `tokenRef` from the server's env, and makes **one authenticated
Taiga call**. `authOk: true` is the load-bearing signal — a reachable but
unauthenticated instance is reported unhealthy.

States you may see:

| Status | Meaning | HTTP |
|---|---|---|
| Not checked | initial — no probe run yet | — |
| Checking | request in flight | — |
| Healthy | reachable **and** authenticated | 200 |
| Unhealthy | reachable but auth failed, or unreachable | 502 |
| Check failed | instance not found, or config error (e.g. `tokenRef` env var unset) | 404 / 500 |

## 5. Test EDA → Taiga

**In the UI:** click **Test EDA** on the instance detail page (or the **Test**
action on the dashboard row). A dialog shows the result and an **Open deep link**
button.

**Or via the API:**

```bash
curl -X POST http://127.0.0.1:3000/api/instances/<id>/test-eda
```

Expected (**HTTP 200**):

```json
{
  "ref": 19,
  "externalId": 21,
  "status": "New/Untriaged",
  "deepLink": "http://localhost:9000/project/intake-1/issue/19",
  "message": "Test ticket #19 is ready in Taiga."
}
```

(`ref`/`externalId` will differ on your instance.) This builds a sample
classified-email event and runs it through the cleared `TaigaTicketSink` — the
exact path EDA uses in production — which creates the issue, maps tags/priority,
and returns the deep-link.

## Expected issue / deep-link / dedupe behavior

- **Issue:** a Taiga issue appears in **`intake-1`** with subject
  `[Geidi Track] Test EDA ticket`, tags `eda` + `normal`, status `New/Untriaged`,
  and `external_reference = ["eda", "geidi-track-test-eda:<id>"]`.
- **Deep link:** `deepLink` opens that issue —
  `http://localhost:9000/project/intake-1/issue/<ref>`. Click **Open deep link**
  (UI) or open the URL.
- **Dedupe / idempotency:** the test event uses a **stable messageId per
  instance**, which the adapter records as the issue's `external_reference`.
  Clicking **Test EDA** again returns the **same `ref`/`externalId`** and creates
  **no duplicate** — re-running the demo is safe.

Verify there's exactly one (replace `<TOKEN>` with `EDA_BOT_APP_TOKEN`):

```bash
curl -s -H "Authorization: Application <TOKEN>" \
  "http://localhost:9000/api/v1/issues?project=2" \
  | grep -o "geidi-track-test-eda" | wc -l   # → 1 (one issue, no matter how many clicks)
```

---

## Run as a container

Geidi Track can run as a container alongside the Taiga stack instead of via
`npm run dev`. Compose joins the existing Taiga network (`docker_taiga`).

1. Provide secrets in **`geidi-track/.env.docker`** (gitignored — copy the
   template and fill in the real bot token):

   ```bash
   cd geidi-track
   cp .env.docker.example .env.docker   # set EDA_BOT_APP_TOKEN
   ```

2. Build and start:

   ```bash
   docker compose up -d                 # in geidi-track/
   ```

3. Verify (the SQLite schema is seeded into the data volume on first boot):

   ```
   http://127.0.0.1:3000/                # dashboard → 200
   http://127.0.0.1:3000/api/instances   # → 200, [] on a fresh volume
   ```

> **Taiga URLs must be reachable from inside Docker.** When registering an
> instance for the containerized app, use the Taiga **service name**, not
> `localhost` — e.g. `apiBaseUrl: http://taiga-gateway/api/v1` (and
> `webBaseUrl: http://taiga-gateway`) instead of `http://localhost:9000/...`.
> `localhost` inside the container points at the container itself, not Taiga.

> **Secrets are runtime env only.** They are injected from `.env.docker` via
> compose `env_file` and are **never baked into the image** (`.env*` is excluded
> by `.dockerignore`).

---

## Demo script (90 seconds)

1. `docker compose up -d` in `taiga-platform/docker`; `npm run dev` in `geidi-track`.
2. Open `http://127.0.0.1:3000` → **Add Client** → register `local-taiga` (table above).
3. Open the instance → **Check health** → green **Healthy** + latency.
4. **Test EDA** → dialog → **Open deep link** → the new issue in Taiga.
5. **Test EDA** again → same issue number, no duplicate (dedupe).

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Health **Unhealthy → unreachable** (502) | Taiga not running — `docker compose up -d` in `taiga-platform/docker`. |
| Health **Check failed** (500), "tokenRef env var not set" | `EDA_BOT_APP_TOKEN` missing from `.env.local` — add it and restart `npm run dev`. |
| Health **Unhealthy**, auth failed (HTTP 401) | Token wrong/expired — re-copy `EDA_BOT_APP_TOKEN` from `taiga-platform/docker/.env`. |
| `/api/resolve` 404 | Unknown or **disabled** `clientRef` — enable the instance (it never falls back to a default). |
| Register fails (400) | Missing required field, a raw `token` field, or `tokenRef` not starting with `env:`. |

## Reset

```bash
# wipe the local registry (Geidi Track)
rm geidi-track/prisma/dev.db && (cd geidi-track && npm run db:push)

# stop Taiga (keep data) / wipe Taiga data
cd taiga-platform/docker && docker compose down        # keep
cd taiga-platform/docker && docker compose down -v     # destructive
```

## Security posture (local MVP)

- No operator auth; bound to **localhost only**.
- Token lives only in env (gitignored); never in SQLite, HTTP responses, or logs.
- `prisma/dev.db` is gitignored.
- `/api/resolve` returns `tokenRef`, never the token, and never a default instance.
