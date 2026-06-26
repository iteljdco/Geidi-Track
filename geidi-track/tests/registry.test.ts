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
