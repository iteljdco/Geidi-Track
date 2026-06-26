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
