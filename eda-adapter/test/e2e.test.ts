import { describe, expect, test } from "bun:test";
import type { ClassifiedEmailEvent } from "../src/eda/index.ts";
import { getActiveTicketSink } from "../src/eda/index.ts";

// Pure (no network) — the binding is OFF unless the feature flag is set.
describe("EDA Taiga binding — feature flag", () => {
  test("disabled by default (no EDA_TAIGA_ENABLED) -> null sink", () => {
    expect(getActiveTicketSink({})).toBeNull();
  });

  test("enabled -> a 'taiga' sink", () => {
    const sink = getActiveTicketSink({ EDA_TAIGA_ENABLED: "true" });
    expect(sink?.binding).toBe("taiga");
  });
});

// Live end-to-end: sample EDA event -> create Taiga issue -> deep link.
// Skips unless the binding is enabled AND a token is present (CI-safe).
const LIVE = getActiveTicketSink(process.env) !== null && Boolean(process.env.TAIGA_APP_TOKEN);
const liveSuite = LIVE ? describe : describe.skip;

liveSuite("EDA Taiga binding — end-to-end (live instance)", () => {
  test(
    "classified email -> issue -> deep link",
    async () => {
      const sink = getActiveTicketSink(process.env);
      expect(sink).not.toBeNull();

      const event: ClassifiedEmailEvent = {
        clientRef: "acme",
        subject: `EDA E2E — printer offline ${Date.now()}`,
        body: "User reports the 3rd-floor printer is offline since this morning.",
        messageId: `<e2e-${Date.now()}@geidi.test>`,
        priority: "high",
        severity: "normal",
        sourceMailbox: "support@acme.example",
        classifierConfidence: 0.94,
      };

      const result = await sink!.createTicket(event);
      expect(result.binding).toBe("taiga");
      expect(result.externalId).toBeGreaterThan(0);
      expect(result.ref).toBeGreaterThan(0);
      expect(result.deepLink).toContain(`/issue/${result.ref}`);
      expect(result.deepLink).toMatch(/^https?:\/\/.+\/project\/.+\/issue\/\d+$/);
      // Non-secret: only the deep-link is surfaced (no token).
      console.error("E2E deep link:", result.deepLink);
    },
    30_000,
  );
});
