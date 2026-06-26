# EDA → Taiga adapter

Smallest-usable adapter from the GEIDI EDA pipeline to a Taiga instance.
Zero runtime dependencies (Bun native `fetch` + `bun:test`).

## Surface

```ts
import { TaigaAdapter, loadConfigFromEnv } from "./src/index.ts";

const taiga = new TaigaAdapter(loadConfigFromEnv());

const t = await taiga.createTicket({ subject: "Printer broken", description: "…" });
//   -> { id, ref, version, statusId, statusName, deepLink, ... }

await taiga.updateTicket(t.id, { statusId: 7, subject: "Printer broken [triaged]" });
//   OCC-safe: reads current version, patches, retries on version conflict.

taiga.deepLink(t.ref); //   -> http://localhost:9000/project/intake-1/issue/<ref>
```

| Method | Purpose |
|---|---|
| `createTicket(input)` | `POST /issues` → `Ticket`. `input` carries `subject`, `description?`, `statusId?`, `priorityId?`, `severityId?`, `tags?`, `externalReference?`. |
| `updateTicket(id, patch)` | OCC-safe update: read version → patch → retry on conflict. **Last-writer-wins**: on a conflict it re-reads the current version and re-applies *the same patch* — it guarantees the write *lands*, not that it *merges*. A concurrent change to a field also in `patch` is overwritten. Callers needing read-modify-write should use `updateTicketAtVersion` and reconcile themselves. |
| `updateTicketAtVersion(id, version, patch)` | single PATCH at a known version; throws `OccConflictError` on stale version |
| `getTicket(id)` / `listStatuses()` | reads |
| `listPriorities()` / `listSeverities()` | `GET /priorities` / `/severities` → `{ id, name }[]` for label→id mapping |
| `listCustomAttributeDefs()` | `GET /issue-custom-attributes` → `{ id, name }[]` (the project's issue custom-attribute *definitions*) |
| `findByExternalReference(ref, system?, pageSize?)` | idempotency lookup — returns the existing `Ticket` for an `external_reference` ref, or `null` |
| `getCustomAttributeValues(id)` / `setCustomAttributeValues(id, values)` | read / OCC-safe set of issue custom-attribute **values** (keyed by definition id) |
| `addComment(id, text)` / `listComments(id)` | OCC-safe comment add (PATCH issue `{comment}`) / read comments from history |
| `deepLink(ref)` | stable web URL for a ticket |

### Field mapping (probed against Taiga 6.9.0)

`ClassifiedEmailEvent` → Taiga issue, performed by `TaigaTicketSink`:

| Event field | Taiga target | How |
|---|---|---|
| `subject` | `subject` | direct |
| `body` (+ provenance footer) | `description` | direct |
| `priority` label | native `priority` **id** | `listPriorities()` → case-insensitive name match (`Low=1, Normal=2, High=3`); **no match ⇒ unset** (project default), never crashes |
| `severity` label | native `severity` **id** | `listSeverities()` → name match (`Wishlist=1, Minor=2, Normal=3, Important=4, Critical=5`); same fallback |
| — | `tags[]` | `["eda", <priority label?>]` (sent as a flat string array; Taiga returns `[[label, color], …]`) |
| `sourceMailbox`, `classifierConfidence`, `messageId` | issue **custom-attribute values** | set via `PATCH /issues/custom-attributes-values/{id}` keyed by definition id (resolved by name; see provisioning below) |
| `messageId` | `external_reference = ["eda", messageId]` | native idempotency key (see dedupe) |
| — | `status` | omitted ⇒ project default (Intake "New/Untriaged") |

### Idempotency / dedupe (`external_reference`)

Every EDA-filed issue carries `external_reference = ["eda", messageId]` (a
`[system, ref]` tuple, settable on create with the bot's add/modify perms).
Before creating, the binding calls `findByExternalReference(messageId)` and
**returns the existing ticket** if the messageId was already filed — same
`messageId` twice ⇒ exactly one issue.

> **6.9.0 limitation:** the `GET /issues?external_reference=…` list filter is
> **not honored server-side** (it returns the whole project). So dedupe does a
> **bounded client-side scan** of the most-recent `pageSize` issues (default 200,
> ordered `-created_date`) and matches on `external_reference[1]`. The dedupe
> window is therefore the last `pageSize` issues — ample for any same-key burst.

### Custom-attribute provisioning (one-time, admin)

The bot sets custom-attribute **values** (it has `modify_issue`) but cannot
create the **definitions** (that is project-admin). Provision the three
definitions once per project via the Django shell (idempotent `get_or_create`):

```bash
cd taiga-platform/docker
docker compose exec -T taiga-back python manage.py shell -c '
from taiga.projects.models import Project
from taiga.projects.custom_attributes.models import IssueCustomAttribute
proj = Project.objects.get(id=2)
for order, name in enumerate(["source_mailbox","classifier_confidence","message_id"], 1):
    IssueCustomAttribute.objects.get_or_create(
        project=proj, name=name,
        defaults={"type":"text","order":order})
'
```

The adapter resolves these definitions **by name** at runtime (ids are
per-instance), so no id is hard-coded.

**Resilience.** Every request retries on **HTTP 429** with exponential backoff
(honoring `Retry-After`, clamped to `TAIGA_MAX_BACKOFF_MS` so a hostile/buggy
upstream header can't wedge a worker). `updateTicket` reconciles **OCC** version
conflicts (server returns HTTP 400 with a `version` error key) by re-reading and
retrying, up to `TAIGA_MAX_RETRIES`.

**Auth.** `Authorization: Application <token>` (Taiga app token — not Bearer).

## EDA event flow (binding)

The adapter is wired into EDA's Ports & Adapters flow as one **binding** (the
Taiga binding; Plane/Xero/Teams/webhook are others — DESIGN §3.5). Code lives in
[`src/eda/`](./src/eda) and imports the Taiga adapter through its package entry
(`../index.ts`; in the EDA monorepo this is `@geidi/eda-taiga-adapter`).

```ts
import { getActiveTicketSink } from "./src/eda/index.ts";

const sink = getActiveTicketSink(process.env);  // null unless EDA_TAIGA_ENABLED=true
const { deepLink } = await sink!.createTicket({
  clientRef: "acme",
  subject: "Printer offline",
  body: "…",
  messageId: "<id@host>",
  priority: "high", severity: "normal",
});
//   classified email -> Taiga issue -> deep-link returned to EDA
```

- **`TicketSink`** (`src/eda/port.ts`) — EDA's adapter port; `TaigaTicketSink` implements it.
- **`ClassifiedEmailEvent`** (`src/eda/event.ts`) — EDA's input event (DESIGN §5.2).
- **`InstanceResolver` / `StaticConfigResolver`** (`src/eda/resolver.ts`) — resolves `clientRef` → instance coordinates + token. Phase-0 reads one static instance from env; **collapses into the Control Plane registry** (`GET /api/resolve`) later, without changing the sink.
- **Feature flag** — `EDA_TAIGA_ENABLED` gates the binding; **default off** (`getActiveTicketSink` returns `null`).

**Mappings (implemented):** native priority/severity ids, `tags[]`, custom-attribute values (`source_mailbox`/`classifier_confidence`/`message_id`), and `message_id` dedupe via `external_reference` — see [Field mapping](#field-mapping-probed-against-taiga-690) and [Idempotency / dedupe](#idempotency--dedupe-external_reference) above. Provenance is *also* mirrored into the issue description (footer) so nothing is lost even if a field is unmapped on a given instance. Status is omitted so tickets land in the project default (Intake "New/Untriaged").

### E2E tests

- `test/e2e.test.ts` — pure flag-gating checks + a basic **sample event → create
  issue → deep link** live case.
- `test/eda-e2e.test.ts` — the **comprehensive** live proof: mapped creation
  (priority/severity ids, tags, custom-attribute values read back), OCC update,
  comment + status change, **dedupe** (same `messageId` ⇒ same ticket, exactly
  one issue), and deep-link shape.

Both live cases skip unless `EDA_TAIGA_ENABLED=true` **and** a token is present.
The comprehensive test does many writes — budget ~90s (its timeout is 120s).

```bash
cd eda-adapter
set -a && source <(grep -E '^EDA_BOT_APP_TOKEN=' ../taiga-platform/docker/.env) && set +a
EDA_TAIGA_ENABLED=true \
TAIGA_API_BASE_URL=http://localhost:9000/api/v1 \
TAIGA_APP_TOKEN="$EDA_BOT_APP_TOKEN" \
TAIGA_PROJECT_ID=2 TAIGA_PROJECT_SLUG=intake-1 \
TAIGA_WEB_BASE_URL=http://localhost:9000 \
~/.bun/bin/bun.exe test test/eda-e2e.test.ts
```

> Taiga's local write path is slow (~10s/write); run the test files individually
> rather than the whole suite at once if you hit a runner-level timeout.

## Configuration (externalized)

All config comes from the environment — see [`.env.example`](./.env.example).
The Phase-0 app token lives in the Taiga stack's gitignored
`taiga-platform/docker/.env` (`EDA_BOT_APP_TOKEN`). When the Control Plane is
built, these values are resolved per-client from the Fleet Registry instead.

## Smoke test (against the local instance)

The suite skips itself unless `TAIGA_APP_TOKEN` is set. To run it against the
running local Taiga instance (sourcing the token from the stack's secret file
without printing it):

```bash
cd eda-adapter
set -a && source <(grep -E '^EDA_BOT_APP_TOKEN=' ../taiga-platform/docker/.env) && set +a
TAIGA_API_BASE_URL=http://localhost:9000/api/v1 \
TAIGA_APP_TOKEN="$EDA_BOT_APP_TOKEN" \
TAIGA_PROJECT_ID=2 \
TAIGA_PROJECT_SLUG=intake-1 \
~/.bun/bin/bun.exe test
```

The smoke test creates one issue in `intake-1` per run (left as evidence; safe
to delete during board hygiene). It asserts: create → `version=1` + deep-link,
update → status change + `version=2`, and OCC (stale version rejected
low-level, auto-resolved by `updateTicket`).

**On accumulating state:** the test does not self-clean — `eda-bot` deliberately
lacks `delete_issue` (least privilege), so it *cannot* delete its own issues.
This is safe in CI because the suite **skips entirely without a token**, so a
normal CI run creates nothing. For repeated live runs, point the test at a
throwaway project (set `TAIGA_PROJECT_ID`/`TAIGA_PROJECT_SLUG`) rather than a
shared one, and let board hygiene reap the evidence issues.
