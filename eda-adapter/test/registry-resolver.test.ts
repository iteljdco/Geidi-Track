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
