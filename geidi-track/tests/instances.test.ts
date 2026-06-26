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
  test("PATCH rejects a raw token field", async () => {
    const created = await (await post(payload)).json();
    const ctx = { params: { id: created.id } };
    const res = await onePATCH(new Request("http://x", {
      method: "PATCH", body: JSON.stringify({ token: "x" }),
    }) as never, ctx);
    expect(res.status).toBe(400);
  });
  test("PATCH rejects a vault: tokenRef (only env: allowed)", async () => {
    const created = await (await post(payload)).json();
    const ctx = { params: { id: created.id } };
    const res = await onePATCH(new Request("http://x", {
      method: "PATCH", body: JSON.stringify({ tokenRef: "vault:foo" }),
    }) as never, ctx);
    expect(res.status).toBe(400);
  });
  test("PATCH on unknown id returns 404", async () => {
    const ctx = { params: { id: "00000000-0000-0000-0000-000000000000" } };
    const res = await onePATCH(new Request("http://x", {
      method: "PATCH", body: JSON.stringify({ enabled: false }),
    }) as never, ctx);
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("not found");
  });
});
