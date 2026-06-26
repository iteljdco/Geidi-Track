# Cloud lift runbook — Taiga instance #1

Provision a **fresh, hardened Taiga instance in the cloud** on a single Linux VM,
reachable at a `geidi.com` subdomain over HTTPS (Let's Encrypt via Caddy), backed
by a **new Supabase Singapore (ap-southeast-1)** database. Then re-point the EDA
adapter at it.

> This is a **fresh provision**, not a data migration. The cloud instance gets
> its own `SECRET_KEY`, admin, and `eda-bot` + app token. The local instance is
> untouched. Decisions locked 2026-06-24: single Linux VM (compose as-is),
> subdomain + LE, new Supabase Singapore.

## Artifacts (in this repo)
- `docker/docker-compose.prod.yml` — Caddy TLS overlay.
- `docker/Caddyfile` — auto-HTTPS reverse proxy → nginx gateway.
- `docker/.env.production.example` — prod env template (fresh secrets, SG DB, real SMTP).

## You-only prerequisites (I can't do these — need your accounts)
1. **VM** — an Ubuntu LTS VM on your provider. Tell me the provider + give SSH access (or run the commands yourself via `! <cmd>`). Security group: **inbound 22, 80, 443 only** — do NOT expose 9000.
2. **DNS** — confirm you control `geidi.com` DNS and pick the exact subdomain (e.g. `intake.taiga.geidi.com`). Add an **A record → VM public IP** before step 5 (LE validation needs it resolving).
3. **Supabase Singapore** — create the new project (steps in §1 below) and give me the **session-pooler** connection string.

---

## 1. Create the Supabase Singapore project (you, in the dashboard)
1. https://supabase.com → **New project**. Region: **Southeast Asia (Singapore) / ap-southeast-1**. Set a strong DB password (save it).
2. Wait for provisioning. Then **Connect** (top bar) → **Session pooler** (NOT Transaction). Copy the URI — shape:
   `postgresql://postgres.<ref>:[PASSWORD]@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres`
3. Give me the host + `postgres.<ref>` user (the **password goes only in the VM `.env`**, never in chat).

## 2. Provision the VM (you / guided)
```bash
# Ubuntu 22.04/24.04 LTS. Install Docker Engine + compose plugin:
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER   # re-login
docker compose version          # confirm v2
```
Firewall / security group: allow 22, 80, 443 inbound only.

## 3. DNS
Add `A  <subdomain>.taiga.geidi.com  ->  <VM public IP>`. Confirm it resolves
(`dig +short <subdomain>.taiga.geidi.com`) before step 5.

## 4. Deploy the stack
```bash
# On the VM, get the repo (git clone, or scp the taiga-platform/ dir).
cd taiga-platform/docker
cp .env.production.example .env
# Fill in .env: fresh TAIGA_SECRET_KEY, RABBITMQ creds/cookie, the SG POSTGRES_*,
# TAIGA_DOMAIN + CADDY_DOMAIN = your subdomain, ACME_EMAIL, real SMTP.
#   python3 -c "import secrets; print(secrets.token_urlsafe(50))"   # SECRET_KEY
#   openssl rand -hex 32                                            # erlang cookie
```

## 5. Bring it up (Caddy gets the cert automatically)
```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env up -d
docker compose -f docker-compose.yml -f docker-compose.prod.yml logs -f caddy   # watch LE issuance
```
Visit `https://<subdomain>.taiga.geidi.com` — valid TLS, Taiga loads.

## 6. Bootstrap + harden (fresh instance) — one idempotent script
Migrations run on first boot. Then run the bootstrap wrapper (covers admin,
`eda-bot` + non-expiring app token, the Intake project with the scrum template's
priorities/severities/roles, the Intake issue statuses, the three EDA provenance
custom attributes, the `EDA Integration` least-privilege role + bot enrolment,
and D-7 hardening). It captures the minted token straight into `.env` as
`EDA_BOT_APP_TOKEN` **without printing it**:

```bash
cd taiga-platform/docker
ADMIN_PASSWORD='<choose a strong admin password>' \
  ./provisioning/bootstrap.sh
# (defaults: PROJECT_SLUG=intake, APP_NAME=eda-bot-app. Override via env if needed.)
```

Idempotent — safe to re-run. Validated end-to-end against a live Taiga 6.9.0
(token confirmed authenticating). The script (`provisioning/bootstrap.py`) does
NOT call `apply_to_project` — Taiga's project-creation signal already applies the
default template; the script reconciles statuses to the Intake set and adds the
EDA pieces on top.

## 7. Verify (fresh-instance gate, fail-closed)
- HTTPS loads, valid cert, HTTP→HTTPS redirect.
- Admin login; create a test issue.
- API reachable: `GET https://<subdomain>.taiga.geidi.com/api/v1/` → 200.
- `/events` websocket proxies (wss).
- D-7 assertions pass.

## 8. Re-point the EDA adapter at the cloud instance
On the adapter side (`eda-adapter`), point config at the cloud instance — the
static resolver makes this a config swap:
```
EDA_TAIGA_ENABLED=true
TAIGA_API_BASE_URL=https://<subdomain>.taiga.geidi.com/api/v1
TAIGA_APP_TOKEN=<cloud eda-bot app token>     # from the VM .env / secrets, never committed
TAIGA_PROJECT_ID=<cloud Intake id>
TAIGA_PROJECT_SLUG=<cloud Intake slug>
TAIGA_WEB_BASE_URL=https://<subdomain>.taiga.geidi.com
```
Run the smoke + comprehensive E2E against the cloud instance — same suites, new target.

## 9. Sentinel gate
Independent gate on the cloud deployment (TLS config, exposure/firewall, secrets-at-rest on the VM, SMTP, D-7) **before** it's considered live.

---

## Tracked follow-ups
- **Exposure hardening:** move the gateway `:9000` host publish into `docker-compose.override.yml` so prod (explicit `-f`) never binds it — currently relying on the VM firewall.
- **Residency:** SG DB satisfies §9.5; confirm any data-residency clauses per client.
- **Fleet:** wildcard `*.taiga.geidi.com` + Traefik and the registry-backed resolver arrive with the Control Plane (deferred).
