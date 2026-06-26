# Taiga Platform — local runtime (Phase 0)

## What this is (plain English)

This repo stands up **one local instance of [Taiga](https://www.taiga.io/)** — an
open-source project/issue-tracking tool — on your machine using Docker. It is a
**hardened, version-pinned** adaptation of the official
[`kaleidos-ventures/taiga-docker`](https://github.com/kaleidos-ventures/taiga-docker)
compose stack.

"Hardened" means: secrets come from an untracked `.env` file, every container
image is pinned to an exact version (no surprise upgrades), the database runs a
supported Postgres, and self-registration is off by default.

The whole thing is designed to **lift unchanged to a cloud Linux VM later** — the
only things that change between local and prod are the values in `.env` and the
forward-checklist at the bottom of this file.

The stack is a handful of containers behind one nginx gateway:

| Container        | Image                                | Role                              |
|------------------|--------------------------------------|-----------------------------------|
| `taiga-gateway`  | `nginx:1.27-alpine`                  | Reverse proxy — the only exposed port (9000) |
| `taiga-front`    | `taigaio/taiga-front:6.9.0`          | Web UI (static SPA)               |
| `taiga-back`     | `taigaio/taiga-back:6.9.0`           | REST API                          |
| `taiga-async`    | `taigaio/taiga-back:6.9.0`           | Background worker (Celery)        |
| `taiga-events`   | `taigaio/taiga-events:6.9.0`         | Websocket push                    |
| `taiga-protected`| `taigaio/taiga-protected:6.9.0`      | Signed media/attachment access    |
| `taiga-db`       | `postgres:16`                        | Database                          |
| `taiga-rabbitmq` | `rabbitmq:3.13-management-alpine`    | Single shared message broker      |

Only `taiga-gateway` is published to the host. Everything else talks over a
private Docker network.

---

## Local run (Docker Desktop / WSL2 on Windows)

Prerequisite: **Docker Desktop with the WSL2 backend** running.

All commands run from the `docker/` directory.

```bash
cd docker

# 1. Create your local env file from the template
cp .env.example .env

# 2. Generate a strong SECRET_KEY and paste it into .env as TAIGA_SECRET_KEY
python -c "import secrets; print(secrets.token_urlsafe(50))"
#   (or:  openssl rand -base64 48)

#    Also replace the CHANGE_ME_* passwords in .env
#    (POSTGRES_PASSWORD, RABBITMQ_PASS, RABBITMQ_ERLANG_COOKIE).

# 3. Start the stack
docker compose up -d

# 4. Watch it come up (first boot runs DB migrations — give it a minute)
docker compose logs -f taiga-back
```

Open the UI at: **http://localhost:9000**

### Create the first admin user

`PUBLIC_REGISTER_ENABLED=False` means nobody can self-register — so create the
superuser manually:

```bash
docker compose run --rm taiga-back python manage.py createsuperuser
```

(Alternatively, the upstream `taiga-manage.sh` / bootstrap can seed sample data;
for a clean hardened instance, `createsuperuser` is preferred.)

### Stop / reset

```bash
docker compose down            # stop, keep data
docker compose down -v         # stop AND wipe volumes (DB, media) — destructive
```

> **Windows line-ending note:** the `.gitattributes` at the repo root forces
> `*.sh` (and `*.conf`, `*.yml`) to **LF**. This prevents a Windows checkout from
> writing CRLF into shell scripts that run inside the Linux containers (a CRLF in
> an entrypoint script produces a `bad interpreter` failure). Do not disable it.

---

## D-7 hardening checklist

| Control | Status | Where |
|---------|--------|-------|
| Disable public self-registration | **DONE (env)** | `PUBLIC_REGISTER_ENABLED=False` in `.env`, injected into `taiga-back` + `taiga-front` |
| Supported database (no EOL Postgres) | **DONE** | `postgres:16` |
| No `:latest` / pinned images | **DONE** | all images carry explicit tags |
| Secrets out of source control | **DONE** | `.env` git-ignored; only `.env.example` tracked |
| Shared `SECRET_KEY` integrity | **DONE** | single `TAIGA_SECRET_KEY` var → back/async/events/protected |
| **All projects private by default** | **TODO (API bootstrap)** | not env-settable; enforce at instance bootstrap — set default project visibility to private |
| **No anonymous / External-User access** | **TODO (API bootstrap)** | not env-settable; disable public project viewing and the "external user" role at bootstrap |

> The two TODO items are **not exposed as environment variables** in Taiga 6.9.x.
> They must be applied as a one-time API/admin bootstrap step on a fresh
> instance (a later task). They are listed here so they are not forgotten.

---

## Deviations from upstream (and why)

1. **Postgres `12.3` → `16`.** Upstream pins `postgres:12.3`, which is **end of
   life** (no security patches). Bumped to the supported `postgres:16`.
   *Non-negotiable security fix.* First boot on 16 is a clean init (no in-place
   major-version upgrade needed since this is a fresh stack).

2. **Every image pinned — no `:latest`.** Upstream uses `taigaio/...:latest`,
   which silently drifts. All images are pinned to **Taiga `6.9.0`** (the 6.9.x
   line), plus `nginx:1.27-alpine`, `rabbitmq:3.13-management-alpine`,
   `postgres:16`. Reproducible builds; no surprise upgrades.

3. **Two RabbitMQ containers → one.** Upstream runs separate
   `taiga-async-rabbitmq` and `taiga-events-rabbitmq` brokers. Collapsed into a
   **single `taiga-rabbitmq`** that both the async worker and the events service
   point at. Fewer moving parts, less memory, one credential set. (A single
   local broker is sufficient; revisit only if you later need broker isolation
   for scale.)

4. **Single shared `SECRET_KEY`.** Driven from one `.env` var
   (`TAIGA_SECRET_KEY`) and injected byte-identically into `taiga-back`,
   `taiga-async`, `taiga-events` and `taiga-protected`. They MUST match or
   events/auth and signed attachment URLs break. **Changing the domain requires
   regenerating it.**

5. **`EMAIL_BACKEND=console` locally.** So invites/password-resets log to console
   instead of hard-failing without an SMTP server. Real SMTP vars are present but
   commented in `.env.example`.

6. Obsolete top-level `version:` compose key removed; added `restart:
   unless-stopped` and healthchecks; mounted the gateway config read-only
   (`:ro`).

---

## Prod-lift forward checklist

When this lifts to a cloud Linux VM, the compose file itself can stay as-is.
Change `.env` and add the following:

- [ ] **Real SMTP.** Set `EMAIL_BACKEND=smtp` and fill the `EMAIL_HOST*` block.
      Without it, **notifications silently no-op** in prod.
- [ ] **TLS scheme.** Set `TAIGA_SCHEME=https` and `WEBSOCKETS_SCHEME=wss`, and
      **regenerate `TAIGA_SECRET_KEY`** for the production domain.
- [ ] **External managed Postgres.** Prefer a managed PG (RDS/Cloud SQL/etc.)
      over the in-stack `taiga-db`; point `POSTGRES_HOST`/creds at it and drop
      the `taiga-db` service + volume. Managed = backups, patching, HA.
- [ ] **Traefik wildcard TLS.** Front the gateway with Traefik (or equivalent)
      terminating TLS via a wildcard cert (Let's Encrypt DNS-01), instead of
      publishing port 9000 in the clear.
- [ ] **Strong secrets.** Rotate every `CHANGE_ME_*` value; never reuse local
      passwords.
- [ ] **Apply the two D-7 API-bootstrap TODOs** (all projects private; no
      anonymous/External-User access) on the fresh prod instance.
- [ ] **Backups / volumes.** Ensure `taiga-media-data` (and DB, if self-hosted)
      are on durable, backed-up storage.

---

## File map

```
taiga-platform/
├── .gitattributes              # LF enforcement (Windows-safe shell scripts)
├── README.md                   # this file
└── docker/
    ├── docker-compose.yml      # hardened, pinned, single-rabbit, PG16 stack
    ├── .env.example            # env template (copy to .env; .env is git-ignored)
    ├── .gitignore              # ignores .env
    └── taiga-gateway/
        └── taiga.conf          # nginx reverse-proxy config
```
