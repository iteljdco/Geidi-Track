# syntax=docker/dockerfile:1
# =============================================================================
# geidi-track (Control Plane) — PRODUCTION image.
#
# Build context MUST be the GEIDI-TAIGA/ parent dir, because geidi-track depends
# on ../eda-adapter via a `file:` dependency that Next consumes as TypeScript
# source (transpilePackages). The compose service sets this context for you:
#     docker build -f geidi-track/Dockerfile -t geidi-track:local ..
#
# Secrets are NEVER baked in — env is injected at runtime by compose (env_file).
# SQLite lives on a mounted volume; a schema-only seed DB is built in and copied
# into the volume on first boot (no Prisma CLI needed at runtime).
# =============================================================================

# ---- Stage 1: builder -------------------------------------------------------
FROM node:20-slim AS builder

# OpenSSL + CA certs: Prisma's engine detection/runtime links against libssl.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# The file: dependency target must exist before `npm ci` resolves it.
COPY eda-adapter ./eda-adapter

# Install against the lockfile first (better layer caching). The adapter is
# resolved from ./eda-adapter; geidi-track's package.json points at ../eda-adapter.
COPY geidi-track/package.json geidi-track/package-lock.json ./geidi-track/
WORKDIR /app/geidi-track
RUN npm ci

# App source. node_modules/.next/.env*/*.db are excluded via .dockerignore,
# so this COPY does not clobber the installed deps.
COPY geidi-track/ ./

# Generate the Prisma client with the Linux engine for THIS image.
RUN npx prisma generate

# Build a schema-only SQLite DB. The runtime entrypoint seeds the data volume
# from this on first boot, so no Prisma CLI is required at runtime.
RUN DATABASE_URL="file:/app/geidi-track/prisma/seed.db" \
      npx prisma db push --skip-generate

# Production build. Point DATABASE_URL at the (empty) seed DB so any build-time
# data collection hits a valid, empty schema instead of failing.
RUN DATABASE_URL="file:/app/geidi-track/prisma/seed.db" npm run build

# Drop dev-only deps (typescript, vitest, prisma CLI). Runtime deps (next, react,
# @prisma/client) and the generated node_modules/.prisma client are kept.
RUN npm prune --omit=dev

# ---- Stage 2: runner --------------------------------------------------------
FROM node:20-slim AS runner

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# DB path on the mounted volume. Not a secret — safe to bake.
ENV DATABASE_URL="file:/data/dev.db"

# Non-root runtime user. Pre-own /data so the named volume inherits writable
# ownership when Docker first materialises it from this image directory.
RUN groupadd -g 1001 nodejs \
 && useradd  -u 1001 -g nodejs -m -s /usr/sbin/nologin nextjs \
 && mkdir -p /data \
 && chown -R nextjs:nodejs /data

WORKDIR /app/geidi-track

# Copy only what `next start` needs at runtime (no src, no eda-adapter source —
# the adapter is already transpiled into .next).
COPY --from=builder --chown=nextjs:nodejs /app/geidi-track/package.json    ./package.json
COPY --from=builder --chown=nextjs:nodejs /app/geidi-track/next.config.mjs ./next.config.mjs
COPY --from=builder --chown=nextjs:nodejs /app/geidi-track/node_modules    ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/geidi-track/.next           ./.next
COPY --from=builder --chown=nextjs:nodejs /app/geidi-track/prisma          ./prisma
COPY --chown=nextjs:nodejs geidi-track/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

USER nextjs
EXPOSE 3000
VOLUME ["/data"]

# Entrypoint seeds the DB on first boot, then starts Next bound to 0.0.0.0
# (the package.json `start` binds 127.0.0.1 for local dev — left untouched).
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
