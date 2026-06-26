# Geidi Track local MVP — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a local-only Geidi Track Admin UI + registry that stores one Taiga instance, resolves its config for EDA, shows authenticated health, and triggers a test EDA→Taiga ticket — reusing the Sentinel-cleared `@geidi/eda-taiga-adapter`.

**Architecture:** A Next.js (App Router) app at `C:\itel\geidi-track` with a Prisma+SQLite registry. It imports the existing adapter package (added `file:` dependency) for the authenticated health probe and the EDA test flow. The adapter gains one additive feature — `RegistryResolver` — so EDA can resolve instances from this registry instead of static env.

**Tech Stack:** Next.js 14 (App Router, route handlers), React, Prisma + SQLite, Vitest (geidi-track tests), TypeScript. Adapter stays Bun/`bun:test`.

## Global Constraints

Every task implicitly includes these (copied from the approved spec):

- **Scope is exactly:** registry, `resolve` endpoint, health check, minimal Admin UI, test EDA ticket flow. Do NOT add cloud, DNS, TLS, billing, provisioning orchestration, multi-instance support, or operator auth.
- **Secrets:** the registry stores **only `tokenRef`** (scheme `env:<NAME>`), **never the token**. The token is never written to the DB, never returned in any HTTP response, never logged.
- **`/api/resolve`** returns `{ apiBaseUrl, projectId, projectSlug, webBaseUrl, tokenRef }` — **tokenRef, not the token**. It **404s on unknown OR disabled `clientRef`** and never falls back to a default instance.
- **Health is strict:** overall healthy = `reachable && authOk`. The authenticated Taiga call is **required**; reachable-but-unauthenticated is **unhealthy**.
- **`RegistryResolver` is additive only.** Do NOT modify `StaticConfigResolver` or any existing adapter logic/methods. Allowed adapter changes: new file `src/eda/registry-resolver.ts`, an added export line in `src/eda/index.ts`, and an added `exports` field in `package.json`.
- **Reuse the adapter**; do not duplicate its token-handling or ticket logic.
- **Bind to localhost only.** No external exposure.
- **Do not touch** the local Taiga stack or its `.env`.

---

## File Structure

**Adapter (`C:\itel\eda-adapter`) — additive only:**
- Create `src/eda/registry-resolver.ts` — `resolveSecret()` + `RegistryResolver`.
- Modify `src/eda/index.ts` — add one export line.
- Modify `package.json` — add `exports` map.
- Create `test/registry-resolver.test.ts` — `bun:test`.

**App (`C:\itel\geidi-track`):**
- `package.json`, `next.config.mjs`, `tsconfig.json`, `.gitignore`, `.env.local` (gitignored), `vitest.config.ts`, `vitest.setup.ts`
- `prisma/schema.prisma`
- `src/lib/db.ts` — Prisma singleton
- `src/lib/registry.ts` — registry CRUD
- `src/lib/health.ts` — strict health probe (reuses adapter)
- `src/lib/eda-test.ts` — sample event → `TaigaTicketSink`
- `src/app/api/instances/route.ts` — GET list, POST create
- `src/app/api/instances/[id]/route.ts` — GET, PATCH
- `src/app/api/resolve/route.ts` — GET resolve
- `src/app/api/instances/[id]/health/route.ts` — GET health
- `src/app/api/instances/[id]/test-eda/route.ts` — POST test
- `src/app/page.tsx` — instances list
- `src/app/instances/[id]/page.tsx` — detail (server)
- `src/app/instances/[id]/InstanceActions.tsx` — client buttons
- `tests/registry.test.ts`, `tests/resolve.test.ts`, `tests/health.test.ts`, `tests/eda-test.test.ts`, `tests/integration.test.ts`

**Repo:** one git repo at `C:\itel` (the pod). If you prefer no git, treat each "Commit" step as a checkpoint.

---

## Task 1: Adapter — `resolveSecret` + `RegistryResolver` (additive)

**Files:**
- Create: `C:\itel\eda-adapter\src\eda\registry-resolver.ts`
- Modify: `C:\itel\eda-adapter\src\eda\index.ts` (add export)
- Modify: `C:\itel\eda-adapter\package.json` (add `exports`)
- Test: `C:\itel\eda-adapter\test\registry-resolver.test.ts`

**Interfaces:**
- Consumes: `TaigaAdapterConfig` (`../config.ts`), `InstanceResolver` (`./resolver.ts`).
- Produces: `resolveSecret(ref: string, env?): string`; `class RegistryResolver implements InstanceResolver` (ctor `(cpBaseUrl: string, env?)`, `resolve(clientRef): Promise<TaigaAdapterConfig>`); `interface ResolveResponse { apiBaseUrl: string; projectId: number; projectSlug: string; webBaseUrl: string; tokenRef: string }`.

- [ ] **Step 1: Write the failing test**

```ts
// C:\itel\eda-adapter\test\registry-resolver.test.ts
import { describe, expect, test } from "bun:test";
import { RegistryResolver, resolveSecret } from "../src/eda/index.ts";

describe("resolveSecret", () => {
  test("env: scheme reads from env", () => {
    expect(resolveSecret("env:MY_TOKEN", { MY_TOKEN: "abc" })).toBe("abc");
  });
  test("missing env var throws (no secret in message)", () => {
    expect(() => resolveSecret("env:NOPE", {})).toThrow(/NOPE/);
  });
  test("unsupported scheme throws", () => {
    expect(() => resolveSecret("vault:foo", {})).toThrow(/scheme/i);
  });
});

describe("RegistryResolver", () => {
  test("builds config from resolve response + env token", async () => {
    const fakeFetch = async () =>
      new Response(
        JSON.stringify({
          apiBaseUrl: "http://localhost:9000/api/v1/",
          projectId: 2,
          projectSlug: "intake-1",
          webBaseUrl: "http://localhost:9000",
          tokenRef: "env:EDA_BOT_APP_TOKEN",
        }),
        { status: 200 },
      );
    const orig = globalThis.fetch;
    globalThis.fetch = fakeFetch as typeof fetch;
    try {
      const r = new RegistryResolver("http://localhost:3000", { EDA_BOT_APP_TOKEN: "tkn" });
      const cfg = await r.resolve("acme");
      expect(cfg.apiBaseUrl).toBe("http://localhost:9000/api/v1");
      expect(cfg.appToken).toBe("tkn");
      expect(cfg.projectId).toBe(2);
      expect(cfg.projectSlug).toBe("intake-1");
    } finally {
      globalThis.fetch = orig;
    }
  });
  test("404 throws unknown/disabled", async () => {
    globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
    const r = new RegistryResolver("http://localhost:3000", {});
    await expect(r.resolve("ghost")).rejects.toThrow(/unknown or disabled/i);
  });
  test("empty clientRef rejected", async () => {
    const r = new RegistryResolver("http://localhost:3000", {});
    await expect(r.resolve("  ")).rejects.toThrow(/clientRef/);
  });
});
```

- [ ] **Step 2: Run the test, verify it fails**

Run: `cd /c/itel/eda-adapter && "$HOME/.bun/bin/bun.exe" test test/registry-resolver.test.ts`
Expected: FAIL — `RegistryResolver`/`resolveSecret` not exported.

- [ ] **Step 3: Create the implementation**

```ts
// C:\itel\eda-adapter\src\eda\registry-resolver.ts
import type { TaigaAdapterConfig } from "../config.ts";
import type { InstanceResolver } from "./resolver.ts";

/** Dereference a tokenRef indirection. MVP supports only the `env:<NAME>` scheme. */
export function resolveSecret(
  ref: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const idx = ref.indexOf(":");
  const scheme = idx === -1 ? ref : ref.slice(0, idx);
  const name = idx === -1 ? "" : ref.slice(idx + 1);
  if (scheme !== "env" || !name) {
    throw new Error(`Unsupported tokenRef scheme '${scheme}' (expected env:<NAME>)`);
  }
  const value = env[name];
  if (!value) throw new Error(`tokenRef env var not set: ${name}`);
  return value;
}

export interface ResolveResponse {
  apiBaseUrl: string;
  projectId: number;
  projectSlug: string;
  webBaseUrl: string;
  tokenRef: string;
}

/**
 * Resolves an instance via the Geidi Track registry (`GET {cpBaseUrl}/api/resolve`).
 * Additive — does NOT change StaticConfigResolver. The token is dereferenced from
 * THIS process's env via resolveSecret(tokenRef); it never transits the registry.
 */
export class RegistryResolver implements InstanceResolver {
  constructor(
    private readonly cpBaseUrl: string,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  async resolve(clientRef: string): Promise<TaigaAdapterConfig> {
    if (!clientRef || !clientRef.trim()) throw new Error("resolve: clientRef is required");
    const url = `${this.cpBaseUrl.replace(/\/+$/, "")}/api/resolve?clientRef=${encodeURIComponent(clientRef)}`;
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (res.status === 404) throw new Error(`resolve: unknown or disabled clientRef '${clientRef}'`);
    if (!res.ok) throw new Error(`resolve: registry returned HTTP ${res.status}`);
    const r = (await res.json()) as ResolveResponse;
    return {
      apiBaseUrl: r.apiBaseUrl.replace(/\/+$/, ""),
      appToken: resolveSecret(r.tokenRef, this.env),
      projectId: r.projectId,
      projectSlug: r.projectSlug,
      webBaseUrl: r.webBaseUrl.replace(/\/+$/, ""),
      maxRetries: 3,
      backoffBaseMs: 250,
      maxBackoffMs: 30_000,
    };
  }
}
```

- [ ] **Step 4: Add the barrel export**

Append to `C:\itel\eda-adapter\src\eda\index.ts`:
```ts
export * from "./registry-resolver.ts";
```

- [ ] **Step 5: Add `exports` to the adapter package.json**

In `C:\itel\eda-adapter\package.json`, add (alongside the existing keys):
```json
  "exports": {
    ".": "./src/index.ts",
    "./eda": "./src/eda/index.ts",
    "./package.json": "./package.json"
  },
```

- [ ] **Step 6: Run tests, verify pass + no regressions**

Run: `cd /c/itel/eda-adapter && "$HOME/.bun/bin/bun.exe" test test/registry-resolver.test.ts`
Expected: PASS (6 tests).
Run: `"$HOME/.bun/bin/bun.exe" test test/smoke.test.ts test/e2e.test.ts test/eda-e2e.test.ts` (without token → cleanly skips live, pure flag tests pass). Expected: 0 fail.

- [ ] **Step 7: Commit**

```bash
cd /c/itel && git init -q 2>/dev/null; git add eda-adapter/src/eda/registry-resolver.ts eda-adapter/src/eda/index.ts eda-adapter/package.json eda-adapter/test/registry-resolver.test.ts
git commit -m "feat(adapter): add RegistryResolver + resolveSecret (additive)"
```

---

## Task 2: Scaffold the Next.js app + prove the adapter import

**Files:**
- Create: `C:\itel\geidi-track\package.json`, `next.config.mjs`, `tsconfig.json`, `.gitignore`, `.env.local`
- Create: `C:\itel\.gitignore` (root)

**Interfaces:**
- Produces: a runnable Next.js app that successfully imports `@geidi/eda-taiga-adapter` and `@geidi/eda-taiga-adapter/eda`.

- [ ] **Step 1: Root .gitignore (protect secrets)**

```gitignore
# C:\itel\.gitignore
**/.env
**/.env.local
**/*.local.txt
**/node_modules/
**/.next/
**/dev.db
**/dev.db-journal
**/test.db
**/dist/
```

- [ ] **Step 2: Create geidi-track/package.json**

```json
{
  "name": "geidi-track",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "next dev -H 127.0.0.1 -p 3000",
    "build": "next build",
    "start": "next start -H 127.0.0.1 -p 3000",
    "test": "vitest run",
    "db:push": "prisma db push",
    "db:generate": "prisma generate"
  },
  "dependencies": {
    "@geidi/eda-taiga-adapter": "file:../eda-adapter",
    "@prisma/client": "^5.18.0",
    "next": "^14.2.5",
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "@types/react": "^18.3.3",
    "prisma": "^5.18.0",
    "typescript": "^5.5.4",
    "vitest": "^2.0.5"
  }
}
```

> Note: `dev`/`start` bind `127.0.0.1` only (Global Constraint: localhost only).

- [ ] **Step 3: next.config.mjs (transpile the adapter source)**

```js
// C:\itel\geidi-track\next.config.mjs
/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@geidi/eda-taiga-adapter"],
};
export default nextConfig;
```

- [ ] **Step 4: tsconfig.json (bundler resolution + .ts specifiers from the adapter)**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["dom", "dom.iterable", "ES2022"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "noEmit": true,
    "jsx": "preserve",
    "strict": true,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "incremental": true,
    "paths": { "@/*": ["./src/*"] },
    "plugins": [{ "name": "next" }]
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
```

- [ ] **Step 5: .env.local (gitignored — holds the token + DB url)**

```bash
# C:\itel\geidi-track\.env.local   (NEVER commit)
DATABASE_URL="file:./dev.db"
# Source the SAME value the local Taiga stack uses; do not paste it into any tracked file.
EDA_BOT_APP_TOKEN=<paste from taiga-platform/docker/.env EDA_BOT_APP_TOKEN>
GEIDI_CP_BASE_URL=http://127.0.0.1:3000
```

Helper to populate the token without echoing it:
```bash
cd /c/itel/geidi-track
grep -E '^EDA_BOT_APP_TOKEN=' ../taiga-platform/docker/.env >> .env.local
printf 'DATABASE_URL="file:./dev.db"\nGEIDI_CP_BASE_URL=http://127.0.0.1:3000\n' >> .env.local
```

- [ ] **Step 6: Install + prove the adapter import compiles**

Create a temporary probe `C:\itel\geidi-track\src\lib\_probe.ts`:
```ts
import { TaigaAdapter } from "@geidi/eda-taiga-adapter";
import { RegistryResolver, resolveSecret } from "@geidi/eda-taiga-adapter/eda";
export const _types = [TaigaAdapter, RegistryResolver, resolveSecret];
```

Run:
```bash
cd /c/itel/geidi-track && npm install && npx tsc --noEmit
```
Expected: no type errors referencing the adapter (the import resolves). If `.ts`-extension resolution errors appear, confirm `moduleResolution: "bundler"` + `allowImportingTsExtensions: true` are set. Then delete the probe:
```bash
rm src/lib/_probe.ts
```

- [ ] **Step 7: Commit**

```bash
cd /c/itel && git add .gitignore geidi-track/package.json geidi-track/next.config.mjs geidi-track/tsconfig.json geidi-track/package-lock.json
git commit -m "chore(geidi-track): scaffold Next.js app + adapter workspace dep"
```

---

## Task 3: Prisma registry model + CRUD lib

**Files:**
- Create: `C:\itel\geidi-track\prisma\schema.prisma`, `src\lib\db.ts`, `src\lib\registry.ts`
- Create: `vitest.config.ts`, `vitest.setup.ts`, `tests\registry.test.ts`

**Interfaces:**
- Produces: `prisma` client singleton (`@/lib/db`); registry fns in `@/lib/registry`:
  `listInstances(): Promise<Instance[]>`, `getInstance(id): Promise<Instance|null>`,
  `getInstanceByClientRef(clientRef): Promise<Instance|null>`,
  `createInstance(data): Promise<Instance>`, `updateInstance(id, data): Promise<Instance>`.
  `Instance` is the Prisma model type.

- [ ] **Step 1: Prisma schema**

```prisma
// C:\itel\geidi-track\prisma\schema.prisma
generator client { provider = "prisma-client-js" }
datasource db { provider = "sqlite"; url = env("DATABASE_URL") }

model Instance {
  id          String   @id @default(cuid())
  clientRef   String   @unique
  name        String
  apiBaseUrl  String
  projectId   Int
  projectSlug String
  webBaseUrl  String
  tokenRef    String   // indirection only, e.g. "env:EDA_BOT_APP_TOKEN" — never the token
  enabled     Boolean  @default(true)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}
```

- [ ] **Step 2: Generate client + push schema to dev + test DBs**

```bash
cd /c/itel/geidi-track && npx prisma generate
DATABASE_URL="file:./dev.db" npx prisma db push
DATABASE_URL="file:./test.db" npx prisma db push
```
Expected: both DBs created, `Instance` table present.

- [ ] **Step 3: Prisma singleton**

```ts
// C:\itel\geidi-track\src\lib\db.ts
import { PrismaClient } from "@prisma/client";
const g = globalThis as unknown as { prisma?: PrismaClient };
export const prisma = g.prisma ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") g.prisma = prisma;
```

- [ ] **Step 4: Vitest config + setup (point tests at test.db)**

```ts
// C:\itel\geidi-track\vitest.config.ts
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { environment: "node", setupFiles: ["./vitest.setup.ts"], include: ["tests/**/*.test.ts"] },
});
```
```ts
// C:\itel\geidi-track\vitest.setup.ts
process.env.DATABASE_URL = "file:./test.db";
```

- [ ] **Step 5: Write the failing registry test**

```ts
// C:\itel\geidi-track\tests\registry.test.ts
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { prisma } from "../src/lib/db";
import {
  createInstance, getInstance, getInstanceByClientRef, listInstances, updateInstance,
} from "../src/lib/registry";

const sample = {
  clientRef: "acme", name: "Acme Intake",
  apiBaseUrl: "http://localhost:9000/api/v1", projectId: 2, projectSlug: "intake-1",
  webBaseUrl: "http://localhost:9000", tokenRef: "env:EDA_BOT_APP_TOKEN",
};

beforeEach(async () => { await prisma.instance.deleteMany(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("registry", () => {
  test("create + read by id + by clientRef", async () => {
    const created = await createInstance(sample);
    expect(created.id).toBeTruthy();
    expect(await getInstance(created.id)).toMatchObject({ clientRef: "acme" });
    expect(await getInstanceByClientRef("acme")).toMatchObject({ name: "Acme Intake" });
  });
  test("list returns all", async () => {
    await createInstance(sample);
    expect((await listInstances()).length).toBe(1);
  });
  test("update changes config + enabled", async () => {
    const c = await createInstance(sample);
    const u = await updateInstance(c.id, { enabled: false, name: "Renamed" });
    expect(u.enabled).toBe(false);
    expect(u.name).toBe("Renamed");
  });
  test("unknown clientRef → null", async () => {
    expect(await getInstanceByClientRef("ghost")).toBeNull();
  });
});
```

- [ ] **Step 6: Run, verify fail**

Run: `cd /c/itel/geidi-track && npx vitest run tests/registry.test.ts`
Expected: FAIL — `../src/lib/registry` not found.

- [ ] **Step 7: Implement registry lib**

```ts
// C:\itel\geidi-track\src\lib\registry.ts
import type { Instance } from "@prisma/client";
import { prisma } from "./db";

export type InstanceInput = Omit<Instance, "id" | "enabled" | "createdAt" | "updatedAt"> & {
  enabled?: boolean;
};

export function listInstances(): Promise<Instance[]> {
  return prisma.instance.findMany({ orderBy: { createdAt: "asc" } });
}
export function getInstance(id: string): Promise<Instance | null> {
  return prisma.instance.findUnique({ where: { id } });
}
export function getInstanceByClientRef(clientRef: string): Promise<Instance | null> {
  return prisma.instance.findUnique({ where: { clientRef } });
}
export function createInstance(data: InstanceInput): Promise<Instance> {
  return prisma.instance.create({ data });
}
export function updateInstance(id: string, data: Partial<InstanceInput>): Promise<Instance> {
  return prisma.instance.update({ where: { id }, data });
}
```

- [ ] **Step 8: Run, verify pass**

Run: `npx vitest run tests/registry.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 9: Commit**

```bash
cd /c/itel && git add geidi-track/prisma geidi-track/src/lib/db.ts geidi-track/src/lib/registry.ts geidi-track/vitest.config.ts geidi-track/vitest.setup.ts geidi-track/tests/registry.test.ts
git commit -m "feat(geidi-track): Prisma SQLite registry + CRUD"
```

---

## Task 4: `/api/resolve` route (tokenRef only, 404 on unknown/disabled)

**Files:**
- Create: `src\app\api\resolve\route.ts`, `tests\resolve.test.ts`

**Interfaces:**
- Consumes: `getInstanceByClientRef` (Task 3).
- Produces: `GET(req): Promise<Response>` exported from the route; JSON `{ apiBaseUrl, projectId, projectSlug, webBaseUrl, tokenRef }`.

- [ ] **Step 1: Write the failing test (call the handler directly)**

```ts
// C:\itel\geidi-track\tests\resolve.test.ts
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "../src/lib/db";
import { createInstance } from "../src/lib/registry";
import { GET } from "../src/app/api/resolve/route";

const base = {
  name: "Acme", apiBaseUrl: "http://localhost:9000/api/v1", projectId: 2,
  projectSlug: "intake-1", webBaseUrl: "http://localhost:9000", tokenRef: "env:EDA_BOT_APP_TOKEN",
};
const call = (qs: string) =>
  GET(new Request(`http://127.0.0.1:3000/api/resolve${qs}`) as never);

beforeEach(async () => { await prisma.instance.deleteMany(); });

describe("GET /api/resolve", () => {
  test("returns config with tokenRef, NEVER a token", async () => {
    await createInstance({ clientRef: "acme", ...base });
    const res = await call("?clientRef=acme");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      apiBaseUrl: "http://localhost:9000/api/v1", projectId: 2,
      projectSlug: "intake-1", webBaseUrl: "http://localhost:9000", tokenRef: "env:EDA_BOT_APP_TOKEN",
    });
    expect(JSON.stringify(body)).not.toMatch(/token["']?\s*:\s*["'][^"']{20,}/i); // no long token value
    expect(body).not.toHaveProperty("appToken");
  });
  test("404 on unknown clientRef", async () => {
    expect((await call("?clientRef=ghost")).status).toBe(404);
  });
  test("404 on disabled clientRef (no default fallback)", async () => {
    await createInstance({ clientRef: "acme", ...base, enabled: false });
    expect((await call("?clientRef=acme")).status).toBe(404);
  });
  test("400 when clientRef missing", async () => {
    expect((await call("")).status).toBe(400);
  });
});
```

- [ ] **Step 2: Run, verify fail**

Run: `npx vitest run tests/resolve.test.ts`
Expected: FAIL — route module not found.

- [ ] **Step 3: Implement the route**

```ts
// C:\itel\geidi-track\src\app\api\resolve\route.ts
import { NextResponse } from "next/server";
import { getInstanceByClientRef } from "@/lib/registry";

export async function GET(req: Request): Promise<Response> {
  const clientRef = new URL(req.url).searchParams.get("clientRef");
  if (!clientRef) return NextResponse.json({ error: "clientRef required" }, { status: 400 });

  const inst = await getInstanceByClientRef(clientRef);
  // 404 on unknown OR disabled — never a default fallback.
  if (!inst || !inst.enabled) {
    return NextResponse.json({ error: "unknown or disabled clientRef" }, { status: 404 });
  }
  // tokenRef only — the token is never returned.
  return NextResponse.json({
    apiBaseUrl: inst.apiBaseUrl,
    projectId: inst.projectId,
    projectSlug: inst.projectSlug,
    webBaseUrl: inst.webBaseUrl,
    tokenRef: inst.tokenRef,
  });
}
```

- [ ] **Step 4: Run, verify pass**

Run: `npx vitest run tests/resolve.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
cd /c/itel && git add geidi-track/src/app/api/resolve/route.ts geidi-track/tests/resolve.test.ts
git commit -m "feat(geidi-track): /api/resolve returns tokenRef only, 404 unknown/disabled"
```

---

## Task 5: `/api/instances` routes (list/create/get/patch)

**Files:**
- Create: `src\app\api\instances\route.ts`, `src\app\api\instances\[id]\route.ts`, `tests\instances.test.ts`

**Interfaces:**
- Consumes: registry CRUD (Task 3).
- Produces: `GET`/`POST` in `instances/route.ts`; `GET`/`PATCH` in `instances/[id]/route.ts`. Responses never include a token.

- [ ] **Step 1: Write the failing test**

```ts
// C:\itel\geidi-track\tests\instances.test.ts
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "../src/lib/db";
import { GET as listGET, POST as createPOST } from "../src/app/api/instances/route";
import { GET as oneGET, PATCH as onePATCH } from "../src/app/api/instances/[id]/route";

const payload = {
  clientRef: "acme", name: "Acme", apiBaseUrl: "http://localhost:9000/api/v1",
  projectId: 2, projectSlug: "intake-1", webBaseUrl: "http://localhost:9000",
  tokenRef: "env:EDA_BOT_APP_TOKEN",
};
const post = (body: unknown) =>
  createPOST(new Request("http://127.0.0.1:3000/api/instances", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }) as never);

beforeEach(async () => { await prisma.instance.deleteMany(); });

describe("/api/instances", () => {
  test("POST creates, GET lists", async () => {
    const created = await (await post(payload)).json();
    expect(created.clientRef).toBe("acme");
    const list = await (await listGET()).json();
    expect(list.length).toBe(1);
  });
  test("GET/:id reads, PATCH updates", async () => {
    const created = await (await post(payload)).json();
    const ctx = { params: { id: created.id } };
    const got = await (await oneGET(new Request("http://x") as never, ctx)).json();
    expect(got.clientRef).toBe("acme");
    const patched = await (await onePATCH(new Request("http://x", {
      method: "PATCH", body: JSON.stringify({ enabled: false }),
    }) as never, ctx)).json();
    expect(patched.enabled).toBe(false);
  });
  test("POST rejects a raw token field", async () => {
    const res = await post({ ...payload, token: "should-not-be-accepted" });
    expect(res.status).toBe(400);
  });
});
```

- [ ] **Step 2: Run, verify fail**

Run: `npx vitest run tests/instances.test.ts` — FAIL (routes missing).

- [ ] **Step 3: Implement collection route**

```ts
// C:\itel\geidi-track\src\app\api\instances\route.ts
import { NextResponse } from "next/server";
import { createInstance, listInstances } from "@/lib/registry";

const REQUIRED = ["clientRef", "name", "apiBaseUrl", "projectId", "projectSlug", "webBaseUrl", "tokenRef"] as const;

export async function GET(): Promise<Response> {
  return NextResponse.json(await listInstances());
}

export async function POST(req: Request): Promise<Response> {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "invalid json" }, { status: 400 });
  // Reject any attempt to store a raw token — only tokenRef is allowed.
  if ("token" in body || "appToken" in body) {
    return NextResponse.json({ error: "store tokenRef, not a token" }, { status: 400 });
  }
  for (const k of REQUIRED) if (body[k] === undefined) {
    return NextResponse.json({ error: `missing ${k}` }, { status: 400 });
  }
  if (typeof body.tokenRef !== "string" || !body.tokenRef.startsWith("env:")) {
    return NextResponse.json({ error: "tokenRef must be 'env:<NAME>'" }, { status: 400 });
  }
  const created = await createInstance({
    clientRef: String(body.clientRef), name: String(body.name),
    apiBaseUrl: String(body.apiBaseUrl), projectId: Number(body.projectId),
    projectSlug: String(body.projectSlug), webBaseUrl: String(body.webBaseUrl),
    tokenRef: String(body.tokenRef), enabled: body.enabled === undefined ? true : Boolean(body.enabled),
  });
  return NextResponse.json(created, { status: 201 });
}
```

- [ ] **Step 4: Implement item route**

```ts
// C:\itel\geidi-track\src\app\api\instances\[id]\route.ts
import { NextResponse } from "next/server";
import { getInstance, updateInstance } from "@/lib/registry";

type Ctx = { params: { id: string } };

export async function GET(_req: Request, { params }: Ctx): Promise<Response> {
  const inst = await getInstance(params.id);
  return inst ? NextResponse.json(inst) : NextResponse.json({ error: "not found" }, { status: 404 });
}

export async function PATCH(req: Request, { params }: Ctx): Promise<Response> {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if ("token" in body || "appToken" in body) {
    return NextResponse.json({ error: "store tokenRef, not a token" }, { status: 400 });
  }
  if (body.tokenRef !== undefined && (typeof body.tokenRef !== "string" || !body.tokenRef.startsWith("env:"))) {
    return NextResponse.json({ error: "tokenRef must be 'env:<NAME>'" }, { status: 400 });
  }
  const allowed = ["name", "apiBaseUrl", "projectId", "projectSlug", "webBaseUrl", "tokenRef", "enabled"];
  const data: Record<string, unknown> = {};
  for (const k of allowed) if (k in body) data[k] = k === "projectId" ? Number(body[k]) : body[k];
  const updated = await updateInstance(params.id, data);
  return NextResponse.json(updated);
}
```

- [ ] **Step 5: Run, verify pass**

Run: `npx vitest run tests/instances.test.ts` — PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
cd /c/itel && git add geidi-track/src/app/api/instances geidi-track/tests/instances.test.ts
git commit -m "feat(geidi-track): /api/instances CRUD (rejects raw token)"
```

---

## Task 6: Strict health check (reuses adapter's authenticated call)

**Files:**
- Create: `src\lib\health.ts`, `src\app\api\instances\[id]\health\route.ts`, `tests\health.test.ts`

**Interfaces:**
- Consumes: `TaigaAdapter`, `resolveSecret`, `TaigaAdapterConfig` from the adapter; `Instance` (Prisma).
- Produces: `checkHealth(inst: Instance): Promise<HealthResult>` where
  `HealthResult = { healthy: boolean; reachable: boolean; authOk: boolean; authedVia: string | null; latencyMs: number; checkedAt: string; error?: string }`; route `GET`.

> **Authenticated call:** reuse the cleared adapter's `listStatuses()` (an authenticated `GET /issue-statuses?project=` — requires the token AND project visibility). This satisfies the "≥1 authenticated Taiga API call" requirement while keeping ALL token handling inside the cleared adapter (no adapter modification). `healthy = reachable && authOk`.

- [ ] **Step 1: Write the failing unit test (inject fetch + a fake adapter call via env-less config)**

```ts
// C:\itel\geidi-track\tests\health.test.ts
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Instance } from "@prisma/client";
import { checkHealth } from "../src/lib/health";

const inst = {
  id: "1", clientRef: "acme", name: "Acme",
  apiBaseUrl: "http://taiga.test/api/v1", projectId: 2, projectSlug: "intake-1",
  webBaseUrl: "http://taiga.test", tokenRef: "env:HEALTH_TOK", enabled: true,
  createdAt: new Date(), updatedAt: new Date(),
} as Instance;

afterEach(() => vi.restoreAllMocks());

describe("checkHealth", () => {
  test("healthy when reachable AND authenticated", async () => {
    process.env.HEALTH_TOK = "tkn";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url: any) => {
      const u = String(url);
      if (u.endsWith("/api/v1/")) return new Response("", { status: 200 });
      if (u.includes("/issue-statuses")) return new Response(JSON.stringify([{ id: 5, name: "New", is_closed: false }]), { status: 200 });
      return new Response("", { status: 404 });
    });
    const r = await checkHealth(inst);
    expect(r.reachable).toBe(true);
    expect(r.authOk).toBe(true);
    expect(r.healthy).toBe(true);
  });

  test("UNHEALTHY when reachable but NOT authenticated", async () => {
    process.env.HEALTH_TOK = "tkn";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url: any) => {
      const u = String(url);
      if (u.endsWith("/api/v1/")) return new Response("", { status: 200 });
      if (u.includes("/issue-statuses")) return new Response("unauthorized", { status: 401 });
      return new Response("", { status: 404 });
    });
    const r = await checkHealth(inst);
    expect(r.reachable).toBe(true);
    expect(r.authOk).toBe(false);
    expect(r.healthy).toBe(false); // strict: reachable-but-unauth is unhealthy
  });

  test("unreachable → unhealthy", async () => {
    process.env.HEALTH_TOK = "tkn";
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));
    const r = await checkHealth(inst);
    expect(r.reachable).toBe(false);
    expect(r.healthy).toBe(false);
  });
});
```

- [ ] **Step 2: Run, verify fail**

Run: `npx vitest run tests/health.test.ts` — FAIL (health.ts missing).

- [ ] **Step 3: Implement health lib**

```ts
// C:\itel\geidi-track\src\lib\health.ts
import { TaigaAdapter, type TaigaAdapterConfig } from "@geidi/eda-taiga-adapter";
import { resolveSecret } from "@geidi/eda-taiga-adapter/eda";
import type { Instance } from "@prisma/client";

export interface HealthResult {
  healthy: boolean;
  reachable: boolean;
  authOk: boolean;
  authedVia: string | null;
  latencyMs: number;
  checkedAt: string;
  error?: string;
}

function toConfig(inst: Instance): TaigaAdapterConfig {
  return {
    apiBaseUrl: inst.apiBaseUrl,
    appToken: resolveSecret(inst.tokenRef), // dereferenced from THIS process env
    projectId: inst.projectId,
    projectSlug: inst.projectSlug,
    webBaseUrl: inst.webBaseUrl,
    maxRetries: 1,
    backoffBaseMs: 250,
    maxBackoffMs: 30_000,
  };
}

export async function checkHealth(inst: Instance): Promise<HealthResult> {
  const start = Date.now();
  const checkedAt = new Date().toISOString();
  const base = inst.apiBaseUrl.replace(/\/+$/, "");

  // 1) reachable (unauthenticated)
  let reachable = false;
  try {
    reachable = (await fetch(`${base}/`, { method: "GET" })).ok;
  } catch {
    return { healthy: false, reachable: false, authOk: false, authedVia: null,
      latencyMs: Date.now() - start, checkedAt, error: "unreachable" };
  }

  // 2) authenticated call (REQUIRED) — reuse cleared adapter; listStatuses needs the token
  let authOk = false;
  let authedVia: string | null = null;
  let error: string | undefined;
  try {
    const statuses = await new TaigaAdapter(toConfig(inst)).listStatuses();
    authOk = Array.isArray(statuses);
    authedVia = "listStatuses";
  } catch {
    error = "auth_failed";
  }

  return {
    healthy: reachable && authOk,
    reachable, authOk, authedVia,
    latencyMs: Date.now() - start, checkedAt, error,
  };
}
```

- [ ] **Step 4: Implement health route**

```ts
// C:\itel\geidi-track\src\app\api\instances\[id]\health\route.ts
import { NextResponse } from "next/server";
import { getInstance } from "@/lib/registry";
import { checkHealth } from "@/lib/health";

export async function GET(_req: Request, { params }: { params: { id: string } }): Promise<Response> {
  const inst = await getInstance(params.id);
  if (!inst) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(await checkHealth(inst));
}
```

- [ ] **Step 5: Run, verify pass**

Run: `npx vitest run tests/health.test.ts` — PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
cd /c/itel && git add geidi-track/src/lib/health.ts geidi-track/src/app/api/instances/[id]/health geidi-track/tests/health.test.ts
git commit -m "feat(geidi-track): strict health (reachable+authenticated via adapter)"
```

---

## Task 7: Test EDA → Taiga flow (lib + route)

**Files:**
- Create: `src\lib\eda-test.ts`, `src\app\api\instances\[id]\test-eda\route.ts`, `tests\eda-test.test.ts`

**Interfaces:**
- Consumes: `TaigaTicketSink`, `ClassifiedEmailEvent`, `InstanceResolver`, `TaigaAdapterConfig`, `resolveSecret` from `@geidi/eda-taiga-adapter/eda` and root.
- Produces: `runEdaTest(inst: Instance): Promise<{ ref: number; deepLink: string; externalId: number }>`; route `POST`.

- [ ] **Step 1: Write the failing test (mock the sink's network via fetch)**

```ts
// C:\itel\geidi-track\tests\eda-test.test.ts
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Instance } from "@prisma/client";
import { runEdaTest } from "../src/lib/eda-test";

const inst = {
  id: "1", clientRef: "acme", name: "Acme",
  apiBaseUrl: "http://taiga.test/api/v1", projectId: 2, projectSlug: "intake-1",
  webBaseUrl: "http://taiga.test", tokenRef: "env:EDATEST_TOK", enabled: true,
  createdAt: new Date(), updatedAt: new Date(),
} as Instance;

afterEach(() => vi.restoreAllMocks());

describe("runEdaTest", () => {
  test("creates a ticket and returns a deep link", async () => {
    process.env.EDATEST_TOK = "tkn";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url: any, init?: any) => {
      const u = String(url);
      if (u.includes("/issues?")) return new Response(JSON.stringify([]), { status: 200 }); // dedupe: none
      if (u.includes("/priorities")) return new Response(JSON.stringify([{ id: 3, name: "High" }]), { status: 200 });
      if (u.includes("/severities")) return new Response(JSON.stringify([{ id: 3, name: "Normal" }]), { status: 200 });
      if (u.endsWith("/issues") && init?.method === "POST")
        return new Response(JSON.stringify({ id: 42, ref: 7, subject: "x", version: 1, status_extra_info: { name: "New/Untriaged" }, external_reference: ["eda", "m"] }), { status: 201 });
      if (u.includes("/issue-custom-attributes")) return new Response(JSON.stringify([]), { status: 200 });
      if (u.includes("/custom-attributes-values/")) return new Response(JSON.stringify({ version: 1, attributes_values: {} }), { status: 200 });
      if (u.match(/\/issues\/42$/)) return new Response(JSON.stringify({ id: 42, ref: 7, subject: "x", version: 1, status_extra_info: { name: "New/Untriaged" }, external_reference: ["eda", "m"] }), { status: 200 });
      return new Response("", { status: 404 });
    });
    const r = await runEdaTest(inst);
    expect(r.ref).toBe(7);
    expect(r.externalId).toBe(42);
    expect(r.deepLink).toBe("http://taiga.test/project/intake-1/issue/7");
  });
});
```

- [ ] **Step 2: Run, verify fail**

Run: `npx vitest run tests/eda-test.test.ts` — FAIL.

- [ ] **Step 3: Implement the lib**

```ts
// C:\itel\geidi-track\src\lib\eda-test.ts
import type { TaigaAdapterConfig } from "@geidi/eda-taiga-adapter";
import {
  type ClassifiedEmailEvent, type InstanceResolver, resolveSecret, TaigaTicketSink,
} from "@geidi/eda-taiga-adapter/eda";
import type { Instance } from "@prisma/client";

class SingleInstanceResolver implements InstanceResolver {
  constructor(private readonly inst: Instance) {}
  async resolve(): Promise<TaigaAdapterConfig> {
    return {
      apiBaseUrl: this.inst.apiBaseUrl,
      appToken: resolveSecret(this.inst.tokenRef),
      projectId: this.inst.projectId,
      projectSlug: this.inst.projectSlug,
      webBaseUrl: this.inst.webBaseUrl,
      maxRetries: 3, backoffBaseMs: 250, maxBackoffMs: 30_000,
    };
  }
}

export async function runEdaTest(
  inst: Instance,
): Promise<{ ref: number; deepLink: string; externalId: number }> {
  const sink = new TaigaTicketSink(new SingleInstanceResolver(inst));
  const event: ClassifiedEmailEvent = {
    clientRef: inst.clientRef,
    subject: `Geidi Track test — ${new Date().toISOString()}`,
    body: "Synthetic EDA event from the Geidi Track Admin UI test button.",
    messageId: `<geiditrack-test-${Date.now()}@geidi.local>`,
    priority: "high", severity: "normal",
    sourceMailbox: "admin@geidi.local", classifierConfidence: 1,
  };
  const result = await sink.createTicket(event);
  return { ref: result.ref, deepLink: result.deepLink, externalId: result.externalId };
}
```

- [ ] **Step 4: Implement the route**

```ts
// C:\itel\geidi-track\src\app\api\instances\[id]\test-eda\route.ts
import { NextResponse } from "next/server";
import { getInstance } from "@/lib/registry";
import { runEdaTest } from "@/lib/eda-test";

export async function POST(_req: Request, { params }: { params: { id: string } }): Promise<Response> {
  const inst = await getInstance(params.id);
  if (!inst) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (!inst.enabled) return NextResponse.json({ error: "instance disabled" }, { status: 409 });
  try {
    return NextResponse.json(await runEdaTest(inst));
  } catch (e) {
    return NextResponse.json({ error: "eda_test_failed", detail: (e as Error).message }, { status: 502 });
  }
}
```

- [ ] **Step 5: Run, verify pass**

Run: `npx vitest run tests/eda-test.test.ts` — PASS (1 test).

- [ ] **Step 6: Commit**

```bash
cd /c/itel && git add geidi-track/src/lib/eda-test.ts geidi-track/src/app/api/instances/[id]/test-eda geidi-track/tests/eda-test.test.ts
git commit -m "feat(geidi-track): test EDA->Taiga ticket flow (lib + route)"
```

---

## Task 8: Minimal Admin UI (list + detail + actions)

**Files:**
- Create: `src\app\layout.tsx`, `src\app\page.tsx`, `src\app\instances\[id]\page.tsx`, `src\app\instances\[id]\InstanceActions.tsx`

**Interfaces:**
- Consumes: registry libs (server components), the health + test-eda routes (client fetch).
- Produces: rendered pages; no token displayed anywhere.

- [ ] **Step 1: Root layout**

```tsx
// C:\itel\geidi-track\src\app\layout.tsx
export const metadata = { title: "Geidi Track (local)" };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", maxWidth: 820, margin: "2rem auto", padding: "0 1rem" }}>
        <h1>Geidi Track <small style={{ color: "#888" }}>(local MVP)</small></h1>
        {children}
      </body>
    </html>
  );
}
```

- [ ] **Step 2: Instances list (server component)**

```tsx
// C:\itel\geidi-track\src\app\page.tsx
import Link from "next/link";
import { listInstances } from "@/lib/registry";

export const dynamic = "force-dynamic";

export default async function Home() {
  const instances = await listInstances();
  return (
    <main>
      <h2>Registered instances</h2>
      {instances.length === 0 && <p>None yet. POST one to <code>/api/instances</code>.</p>}
      <ul>
        {instances.map((i) => (
          <li key={i.id}>
            <Link href={`/instances/${i.id}`}>{i.name}</Link>{" "}
            <code>{i.clientRef}</code> → {i.apiBaseUrl} (project {i.projectSlug})
            {" "}{i.enabled ? "" : "· disabled"}
            {" "}· token: <code>{i.tokenRef}</code>
          </li>
        ))}
      </ul>
    </main>
  );
}
```

- [ ] **Step 3: Detail page (server component) + actions (client)**

```tsx
// C:\itel\geidi-track\src\app\instances\[id]\page.tsx
import { notFound } from "next/navigation";
import { getInstance } from "@/lib/registry";
import { InstanceActions } from "./InstanceActions";

export const dynamic = "force-dynamic";

export default async function InstancePage({ params }: { params: { id: string } }) {
  const inst = await getInstance(params.id);
  if (!inst) notFound();
  return (
    <main>
      <p><a href="/">← all instances</a></p>
      <h2>{inst.name}</h2>
      <ul>
        <li>clientRef: <code>{inst.clientRef}</code></li>
        <li>API: <code>{inst.apiBaseUrl}</code></li>
        <li>project: <code>{inst.projectSlug}</code> (id {inst.projectId})</li>
        <li>web: <code>{inst.webBaseUrl}</code></li>
        <li>token ref: <code>{inst.tokenRef}</code> (value never shown)</li>
        <li>enabled: {String(inst.enabled)}</li>
      </ul>
      <InstanceActions id={inst.id} />
    </main>
  );
}
```

```tsx
// C:\itel\geidi-track\src\app\instances\[id]\InstanceActions.tsx
"use client";
import { useState } from "react";

export function InstanceActions({ id }: { id: string }) {
  const [health, setHealth] = useState<string>("");
  const [ticket, setTicket] = useState<{ deepLink?: string; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function checkHealth() {
    setBusy(true); setHealth("checking…");
    const r = await fetch(`/api/instances/${id}/health`).then((x) => x.json());
    setHealth(`${r.healthy ? "🟢 healthy" : "🔴 unhealthy"} — reachable=${r.reachable} authOk=${r.authOk} (${r.latencyMs}ms${r.authedVia ? ", via " + r.authedVia : ""})`);
    setBusy(false);
  }
  async function testEda() {
    setBusy(true); setTicket(null);
    const r = await fetch(`/api/instances/${id}/test-eda`, { method: "POST" }).then((x) => x.json());
    setTicket(r); setBusy(false);
  }

  return (
    <section style={{ marginTop: "1.5rem" }}>
      <button onClick={checkHealth} disabled={busy}>Check health</button>{" "}
      <button onClick={testEda} disabled={busy}>Test EDA ticket</button>
      {health && <p>Health: {health}</p>}
      {ticket?.deepLink && <p>Ticket created: <a href={ticket.deepLink} target="_blank" rel="noreferrer">{ticket.deepLink}</a></p>}
      {ticket?.error && <p style={{ color: "crimson" }}>Error: {ticket.error}</p>}
    </section>
  );
}
```

- [ ] **Step 4: Build to verify the app compiles**

Run: `cd /c/itel/geidi-track && npm run build`
Expected: build succeeds (routes + pages compiled, adapter transpiled).

- [ ] **Step 5: Commit**

```bash
cd /c/itel && git add geidi-track/src/app/layout.tsx geidi-track/src/app/page.tsx geidi-track/src/app/instances
git commit -m "feat(geidi-track): minimal Admin UI (list, detail, health/test actions)"
```

---

## Task 9: Live integration test (CI-safe skip)

**Files:**
- Create: `tests\integration.test.ts`

**Interfaces:**
- Consumes: registry libs, `checkHealth`, `runEdaTest`. Hits the running local Taiga.

- [ ] **Step 1: Write the integration test**

```ts
// C:\itel\geidi-track\tests\integration.test.ts
import { beforeAll, describe, expect, test } from "vitest";
import { prisma } from "../src/lib/db";
import { createInstance } from "../src/lib/registry";
import { checkHealth } from "../src/lib/health";
import { runEdaTest } from "../src/lib/eda-test";

// Runs only against a live local Taiga with a token present.
const LIVE = Boolean(process.env.EDA_BOT_APP_TOKEN);
const suite = LIVE ? describe : describe.skip;

suite("live integration (local Taiga)", () => {
  let id = "";
  beforeAll(async () => {
    await prisma.instance.deleteMany();
    const inst = await createInstance({
      clientRef: "local", name: "Local Intake",
      apiBaseUrl: "http://localhost:9000/api/v1", projectId: 2, projectSlug: "intake-1",
      webBaseUrl: "http://localhost:9000", tokenRef: "env:EDA_BOT_APP_TOKEN",
    });
    id = inst.id;
  });

  test("health is green with a real authenticated call", async () => {
    const inst = await prisma.instance.findUniqueOrThrow({ where: { id } });
    const h = await checkHealth(inst);
    expect(h.reachable).toBe(true);
    expect(h.authOk).toBe(true);
    expect(h.healthy).toBe(true);
    expect(h.authedVia).toBe("listStatuses");
  }, 30_000);

  test("test-eda creates a ticket with a deep link", async () => {
    const inst = await prisma.instance.findUniqueOrThrow({ where: { id } });
    const r = await runEdaTest(inst);
    expect(r.ref).toBeGreaterThan(0);
    expect(r.deepLink).toContain(`/project/intake-1/issue/${r.ref}`);
  }, 60_000);
});
```

- [ ] **Step 2: Run with the token (live)**

```bash
cd /c/itel/geidi-track
set -a && source <(grep -E '^EDA_BOT_APP_TOKEN=' ../taiga-platform/docker/.env) && set +a
DATABASE_URL="file:./test.db" npx vitest run tests/integration.test.ts
```
Expected: 2 pass (health green via `listStatuses`; ticket created with deep link).

- [ ] **Step 3: Verify CI-safe skip (no token)**

Run: `cd /c/itel/geidi-track && npx vitest run tests/integration.test.ts`
Expected: tests skipped, 0 fail, exit 0.

- [ ] **Step 4: Run the full suite**

Run: `npx vitest run` — all unit suites pass; live suite skips without token.

- [ ] **Step 5: Commit**

```bash
cd /c/itel && git add geidi-track/tests/integration.test.ts
git commit -m "test(geidi-track): live integration (health + test-eda) CI-safe skip"
```

---

## Task 10: Manual verification + README + RegistryResolver wiring note

**Files:**
- Create: `geidi-track\README.md`

- [ ] **Step 1: Seed the one local instance (so the UI shows it)**

```bash
cd /c/itel/geidi-track
set -a && source <(grep -E '^EDA_BOT_APP_TOKEN=' ../taiga-platform/docker/.env) && set +a
# ensure .env.local has the token (see Task 2 Step 5), then start dev:
npm run dev &
sleep 4
curl -s -X POST http://127.0.0.1:3000/api/instances -H 'content-type: application/json' \
  -d '{"clientRef":"local","name":"Local Intake","apiBaseUrl":"http://localhost:9000/api/v1","projectId":2,"projectSlug":"intake-1","webBaseUrl":"http://localhost:9000","tokenRef":"env:EDA_BOT_APP_TOKEN"}'
```
> If the context-mode hook blocks host `curl`, register via the UI form or `node`/Bun fetch instead.

- [ ] **Step 2: Manual UI checks (browser at http://127.0.0.1:3000)**

  - List shows "Local Intake"; the token VALUE is nowhere on the page (only `env:EDA_BOT_APP_TOKEN`).
  - Detail → **Check health** → 🟢 healthy, `authOk=true`, `via listStatuses`.
  - Detail → **Test EDA ticket** → a clickable deep link `…/project/intake-1/issue/<ref>`; opening it shows the issue in Taiga.
  - `curl -s 'http://127.0.0.1:3000/api/resolve?clientRef=local'` → JSON with `tokenRef`, **no token**; `?clientRef=ghost` → 404.

- [ ] **Step 3: README (run + RegistryResolver wiring)**

```markdown
# Geidi Track (local MVP)

Local Admin UI + registry for one Taiga instance: register it, resolve its config
for EDA, see authenticated health, and fire a test EDA→Taiga ticket. Local-only.

## Run
1. `npm install`
2. `npx prisma generate && DATABASE_URL="file:./dev.db" npx prisma db push`
3. Create `.env.local` (gitignored) with `DATABASE_URL`, `EDA_BOT_APP_TOKEN`
   (sourced from `../taiga-platform/docker/.env`), `GEIDI_CP_BASE_URL`.
4. `npm run dev` → http://127.0.0.1:3000 (binds localhost only).

## Security
- Registry stores only `tokenRef` (`env:<NAME>`); the token lives in `.env.local`
  (gitignored), never in the DB, HTTP responses, or logs.
- `/api/resolve` returns `tokenRef`, not the token; 404s on unknown/disabled clientRef.
- Health is strict: reachable **and** an authenticated Taiga call (`listStatuses`).

## EDA wiring (RegistryResolver)
EDA resolves instances from this registry instead of static env:
```ts
import { RegistryResolver, TaigaTicketSink } from "@geidi/eda-taiga-adapter/eda";
const sink = new TaigaTicketSink(new RegistryResolver(process.env.GEIDI_CP_BASE_URL!));
await sink.createTicket(event); // resolves event.clientRef via GET /api/resolve
```
The token is dereferenced from EDA's own env via `resolveSecret(tokenRef)`.
```

- [ ] **Step 4: Final full-suite gate**

Run (adapter): `cd /c/itel/eda-adapter && "$HOME/.bun/bin/bun.exe" test` → 0 fail (live skips without token).
Run (app): `cd /c/itel/geidi-track && npx vitest run` → 0 fail (live skips without token).

- [ ] **Step 5: Commit**

```bash
cd /c/itel && git add geidi-track/README.md
git commit -m "docs(geidi-track): README + RegistryResolver wiring"
```

---

## Self-Review

**Spec coverage:**
- Registry (one instance) → Tasks 3, 5. ✓
- `resolve` endpoint (tokenRef only, 404 unknown/disabled) → Task 4. ✓
- Health (≥1 authenticated call, strict) → Task 6 + live Task 9. ✓
- Minimal Admin UI → Task 8. ✓
- Test EDA ticket flow → Task 7 + live Task 9. ✓
- Reuse adapter; store only tokenRef → Tasks 1, 4, 5, 6, 7 (rejects raw token). ✓
- RegistryResolver additive; StaticConfigResolver untouched → Task 1 (new file + export + package exports only). ✓
- Non-goals (cloud/DNS/TLS/auth/billing/provisioning/multi-instance) → none introduced. ✓

**Placeholder scan:** No TBD/TODO; every step has concrete code + commands. The one `<paste …>` is a deliberate secret the engineer supplies into a gitignored file, not a code placeholder.

**Type consistency:** `HealthResult` (Task 6) used consistently by Task 8 UI + Task 9. `Instance` is the Prisma type throughout. `RegistryResolver`/`resolveSecret` signatures match between Task 1 (def) and Tasks 6/7/10 (use). `runEdaTest` return shape `{ ref, deepLink, externalId }` matches Task 7 def, Task 8 UI, Task 9 assertions. `getInstanceByClientRef` defined Task 3, used Task 4.

**Note:** Spec §7 illustrated the authenticated call as `GET /users/me`; the plan uses the adapter's existing `listStatuses()` instead — it is authenticated AND reuses cleared token handling (no adapter modification), satisfying the "≥1 authenticated Taiga API call" requirement more strictly (proves the bot can actually see the project).
