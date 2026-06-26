# EDA → Taiga Integration — Verification (Phase 0)

Proves the EDA adapter path against the single local Taiga instance: a dedicated
service account authenticates with a non-expiring **Application Token** and can
**create** and **update** issues through the public HTTP API, with optimistic
concurrency control (OCC) enforced. Run on 2026-06-24 against the local instance
(`taiga-docker` 6.9.0, Supabase session-pooler DB, gateway on `:9000`).

> No secrets appear in this document. The bot password and app token live only in
> the gitignored `docker/.env` (`EDA_BOT_PASSWORD`, `EDA_BOT_APP_TOKEN`).

## Service account

| Field | Value |
|---|---|
| username | `eda-bot` (id 6) |
| email | `eda-bot@geidi.local` |
| is_active | true |
| auth | `Authorization: Application <token>` (NOT `Bearer`) — Taiga `external_apps` ApplicationToken, non-expiring |
| token storage | `docker/.env` → `EDA_BOT_APP_TOKEN` (75 chars), gitignored |

The bot is created + token minted by Sentinel during the D-7 gate. Identity check:

```bash
set -a && source <(grep -E '^EDA_BOT_APP_TOKEN=' .env) && set +a
curl -s -H "Authorization: Application $EDA_BOT_APP_TOKEN" \
  http://localhost:9000/api/v1/users/me
# -> 200  {"id":6,"username":"eda-bot","is_active":true,...}
```

## Authorization model (least privilege)

By default `eda-bot` is a member of **no** project (all projects are private per
D-7), so it sees nothing — the correct secure default. To write to a client
project it is enrolled with a **dedicated minimal role**, NOT a human team role.
In production the Control Plane grants this at provision time.

- **Target project:** `intake-1` (id 2) — the real working project.
- **Role:** `EDA Integration` (created on the project) — permissions:
  `view_project, view_issues, add_issue, modify_issue, comment_issue`.
  Deliberately **no** `delete_issue` — a bot never destroys records.

```python
# docker compose exec -T taiga-back python manage.py shell -c "<base64 exec>"
from taiga.projects.models import Project, Membership
from taiga.users.models import Role, User
p = Project.objects.get(id=2)
eda = User.objects.get(username='eda-bot')
role, _ = Role.objects.get_or_create(project=p, slug='eda-integration',
    defaults={'name':'EDA Integration','order':10,'computable':True})
role.permissions = ['view_project','view_issues','add_issue','modify_issue','comment_issue']
role.save()
Membership.objects.get_or_create(project=p, user=eda, defaults={'role':role,'is_admin':False})
```

After enrollment the bot sees exactly one project:
`GET /api/v1/projects` → `[{slug: "intake-1"}]`.

## API proof — create, update, OCC

Executed over HTTP through the nginx gateway (`http://taiga-gateway/api/v1`,
`Host: localhost:9000`) authenticated as `eda-bot`. This is the exact path the
adapter's `create_ticket` / `update_ticket` will use.

| Step | Call | Result |
|---|---|---|
| `create_ticket` | `POST /issues` `{project:2,status:5,subject,description}` | **201** — id=4, ref=**#2**, status=`New/Untriaged`, version=**1**, owner=`eda-bot` |
| read-back | `GET /issues/4` | 200 — subject + status confirmed, version 1 |
| `update_ticket` | `PATCH /issues/4` `{version:1,status:7,subject:"…[triaged]"}` | **200** — status→`Triaged`, version→**2** |
| read-back | `GET /issues/4` | 200 — new subject + `Triaged`, version 2 |
| OCC conflict | `PATCH /issues/4` `{version:1,…}` (stale) | **400** — `{"version":"The version doesn't match with the current one"}` |

**Key findings**

- **Create + update work end-to-end** through gateway → backend with app-token auth.
- **OCC is enforced** via the issue `version` field: an update must echo the current
  `version`; a stale version is rejected with **HTTP 400**. The adapter must read
  current `version`, send it on `PATCH`, and on 400 re-fetch and retry (last-writer
  reconciliation). (Separately, the adapter should treat **HTTP 429** as rate-limit
  backoff.)
- **Deep-link** pattern for a ticket: `http://localhost:9000/project/<slug>/issue/<ref>`
  → e.g. `…/project/intake-1/issue/2`. In prod, swap host for the instance domain.

## Notes / hygiene

- **Duplicate-project correction:** the junk duplicate is **project 1 (`intake`)** —
  0 roles, 0 members, holding 2 identical phantom `Test issue — end-to-end smoke`
  rows left over from the earlier RabbitMQ-500 debugging. The genuine working
  project is **project 2 (`intake-1`)**. (This reverses the earlier note that called
  id 2 the duplicate.) Cleanup is a Tempo board-hygiene task, non-blocking.
- The verification issue (`intake-1` #2, "EDA smoke — laptop won't boot [triaged by
  adapter]") is left in place as evidence; safe to delete during hygiene.

## Adapter module

The manual proof above is now codified as a reusable adapter:
**`C:\itel\eda-adapter\`** (`@geidi/eda-taiga-adapter`, Bun/TypeScript, zero deps).
Surface: `createTicket`, `updateTicket` (OCC-safe), `updateTicketAtVersion`,
`getTicket`, `listStatuses`, `deepLink`; every request retries on HTTP 429 with
backoff. Config is fully externalized (`.env`; see `eda-adapter/.env.example`).
A `bun test` smoke suite runs the create → update → OCC flow against this local
instance and **passes** (it skips itself when `TAIGA_APP_TOKEN` is absent).

> Note: Taiga's write path (issue create/update) does synchronous history +
> notification work and takes ~10s per write locally — the smoke test uses
> generous timeouts accordingly. This is a Taiga characteristic, not adapter latency.

### EDA event flow (binding)

The adapter is wired into EDA's Ports & Adapters flow as the **Taiga binding**
(`eda-adapter/src/eda/`): `getActiveTicketSink()` returns a `TicketSink` that
maps a `ClassifiedEmailEvent` → `createTicket` → deep-link. It is **feature-
flagged off by default** (`EDA_TAIGA_ENABLED`), uses the Sentinel-cleared
env-only token handling, and resolves the instance via a `StaticConfigResolver`
that collapses into the Control Plane registry later. An end-to-end test
(`test/e2e.test.ts`) runs **sample event → Taiga issue → deep link** against this
instance and **passes** (e.g. `…/project/intake-1/issue/9`); it skips unless the
flag is on and a token is present.

**Sentinel binding gate: PASS — clear to push** (all findings LOW/INFO). Hard
pre-condition carried to the Control Plane phase: before a second instance
exists, the resolver must route on `clientRef`, **throw on an unknown ref (no
default fallback)**, and fetch the token per-instance via the secrets manager —
otherwise every client would resolve to the one env-configured instance. Also
tracked: `message_id` idempotency before high-volume prod; finite-guards on
numeric env vars; EDA must not log `TaigaError.body` verbatim.

## Forward (when the Control Plane is built)

- Per-client provisioning creates the `eda-bot` membership + `EDA Integration` role
  on each instance automatically; the adapter resolves `base_url` + app token from
  the Fleet Registry instead of static `.env`.
- Prod: HTTPS host, real instance domain in deep-links, residency in ap-southeast-1.
