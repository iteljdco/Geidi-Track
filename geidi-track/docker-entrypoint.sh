#!/bin/sh
# =============================================================================
# geidi-track container entrypoint.
# 1. Seed the SQLite schema into the data volume on first boot (idempotent).
# 2. Start Next.js bound to 0.0.0.0 so it is reachable from outside the container.
# =============================================================================
set -e

DB_PATH="/data/dev.db"
SEED_DB="/app/geidi-track/prisma/seed.db"

if [ ! -f "$DB_PATH" ]; then
  echo "[geidi-track] No database at $DB_PATH — seeding schema from $SEED_DB"
  cp "$SEED_DB" "$DB_PATH"
else
  echo "[geidi-track] Existing database found at $DB_PATH — leaving it as-is"
fi

echo "[geidi-track] Starting Next.js on 0.0.0.0:3000"
exec node_modules/.bin/next start -H 0.0.0.0 -p 3000
