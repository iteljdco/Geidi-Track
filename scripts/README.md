# scripts

## provision-local.mjs

The simplest provisioning pipeline: idempotently provisions the **existing local
Taiga instance** and registers it in the local **Geidi Track** Control Plane,
then verifies it end to end.

Steps:

1. **Bootstrap Taiga** — `docker compose up -d` in `taiga-platform/docker`, then
   waits for the Taiga API to respond.
2. **Register instance** — creates the instance in Geidi Track, or reconciles the
   existing record toward the desired state (idempotent).
3. **Run health** — authenticated probe through the registry.
4. **Run Test EDA** — files a sample Taiga ticket (dedupes on re-run).

### Prerequisites

- Docker running (for the Taiga stack).
- **Geidi Track running** and reachable (the script registers against it):
  `cd geidi-track && npm run dev` (or `docker compose up -d`).
- `EDA_BOT_APP_TOKEN` present in Geidi Track's environment — the script stores
  only the `tokenRef` indirection and never the raw token.

### Run

```bash
node scripts/provision-local.mjs
```

Re-running is safe: bootstrap is a no-op if Taiga is up, registration converges
to the desired record, and Test EDA returns the same issue.

### Config (env overrides, all optional)

| Var | Default | Meaning |
|---|---|---|
| `GEIDI_CP_BASE_URL` | `http://127.0.0.1:3000` | Control Plane base URL |
| `TAIGA_API_BASE` | `http://localhost:9000/api/v1` | Taiga REST API base |
| `TAIGA_WEB_BASE` | `http://localhost:9000` | Taiga browser base (deep links) |
| `TAIGA_COMPOSE_DIR` | `../taiga-platform/docker` | compose dir to bring up |
| `CLIENT_REF` | `local-taiga` | routing key |
| `INSTANCE_NAME` | `Local Taiga` | display name |
| `PROJECT_ID` | `2` | Taiga project id |
| `PROJECT_SLUG` | `intake-1` | Taiga project slug |
| `TOKEN_REF` | `env:EDA_BOT_APP_TOKEN` | token indirection (never a raw token) |
| `SKIP_TAIGA_BOOTSTRAP` | `0` | set `1` to skip `docker compose up` |

### Out of scope (deliberately)

No cloud infrastructure, DNS, TLS, billing, monitoring, or multi-client
automation. Local single-instance only.
