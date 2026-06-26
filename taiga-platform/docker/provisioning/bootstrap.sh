#!/usr/bin/env bash
# Idempotent Taiga provisioning wrapper. Run from taiga-platform/docker.
#
#   ADMIN_PASSWORD=... ./provisioning/bootstrap.sh
#
# Runs provisioning/bootstrap.py inside taiga-back and captures the minted
# eda-bot app token straight into ./.env (as EDA_BOT_APP_TOKEN) WITHOUT printing
# it. All other output is non-secret. Safe to re-run.
#
# Override the compose invocation for local vs prod:
#   DC="docker compose"  (local; auto-loads docker-compose.override.yml)
#   DC="docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env"  (prod, default)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DC="${DC:-docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env}"
ENV_FILE="${ENV_FILE:-.env}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "bootstrap: $ENV_FILE not found (run from taiga-platform/docker)" >&2
  exit 1
fi

# Forward only the vars the script reads (those that are set in this shell).
PASS_ENV=()
for v in ADMIN_USERNAME ADMIN_EMAIL ADMIN_PASSWORD \
         EDA_BOT_USERNAME EDA_BOT_EMAIL EDA_BOT_PASSWORD \
         PROJECT_NAME PROJECT_SLUG APP_NAME APP_NEXT_URL; do
  if [[ -n "${!v:-}" ]]; then PASS_ENV+=(-e "$v"); fi
done

B64="$(base64 -w0 "$HERE/bootstrap.py")"

# Capture combined output; we filter to the known prefixes below.
OUT="$($DC exec -T "${PASS_ENV[@]}" taiga-back \
        python manage.py shell -c "import base64;exec(base64.b64decode('$B64').decode('utf-8'))" 2>&1)"

# Print non-secret progress lines.
echo "$OUT" | grep -E '^BOOTSTRAP: ' || true

# Extract the token marker (the only secret line) and persist it without echoing.
TOKEN_LINE="$(printf '%s\n' "$OUT" | grep -E '^__BOOTSTRAP_SECRET__ EDA_BOT_APP_TOKEN=' || true)"
if [[ -z "$TOKEN_LINE" ]]; then
  echo "bootstrap: ERROR — no token produced. Full output:" >&2
  echo "$OUT" >&2
  exit 1
fi
TOKEN="${TOKEN_LINE#*EDA_BOT_APP_TOKEN=}"

if grep -qE '^EDA_BOT_APP_TOKEN=' "$ENV_FILE"; then
  echo "bootstrap: EDA_BOT_APP_TOKEN already present in $ENV_FILE — left unchanged (len ${#TOKEN})."
else
  printf 'EDA_BOT_APP_TOKEN=%s\n' "$TOKEN" >> "$ENV_FILE"
  echo "bootstrap: EDA_BOT_APP_TOKEN appended to $ENV_FILE (len ${#TOKEN})."
fi

unset TOKEN TOKEN_LINE OUT
echo "bootstrap: complete."
