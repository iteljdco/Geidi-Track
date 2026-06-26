import { beforeAll, describe, expect, test } from "bun:test";
import { loadConfigFromEnv, OccConflictError, TaigaAdapter } from "../src/index.ts";

// Real smoke test against a live Taiga instance. Skips itself when the app
// token is absent so the suite is safe to run in CI without an instance.
const RUN = Boolean(process.env.TAIGA_APP_TOKEN);
const suite = RUN ? describe : describe.skip;

suite("Taiga adapter — local smoke", () => {
  let adapter: TaigaAdapter;
  let altStatusId: number;
  let created: Awaited<ReturnType<TaigaAdapter["createTicket"]>>;

  // Taiga's write path (issue create/update) does synchronous history +
  // notification work and can take ~10s per write locally, so timeouts are
  // generous on purpose.
  beforeAll(async () => {
    adapter = new TaigaAdapter(loadConfigFromEnv());
    const statuses = await adapter.listStatuses();
    expect(statuses.length).toBeGreaterThan(0);
    // A status to move the ticket into during update_ticket.
    altStatusId = statuses[statuses.length - 1].id;
  }, 30_000);

  test("create_ticket -> 201 with ref, version=1, deep-link", async () => {
    created = await adapter.createTicket({
      subject: `EDA adapter smoke ${Date.now()}`,
      description: "Created by the adapter smoke test.",
    });
    expect(created.id).toBeGreaterThan(0);
    expect(created.ref).toBeGreaterThan(0);
    expect(created.version).toBe(1);
    expect(created.deepLink).toContain(`/issue/${created.ref}`);
  }, 30_000);

  test("update_ticket -> status change bumps version to 2", async () => {
    const updated = await adapter.updateTicket(created.id, {
      statusId: altStatusId,
      subject: `${created.subject} [triaged]`,
    });
    expect(updated.statusId).toBe(altStatusId);
    expect(updated.version).toBe(2);
    expect(updated.subject).toContain("[triaged]");
  }, 30_000);

  test("OCC -> stale version rejected low-level, auto-resolved by updateTicket", async () => {
    const current = await adapter.getTicket(created.id);

    // First write at the current version succeeds and bumps the server version.
    await adapter.updateTicketAtVersion(created.id, current.version, {
      subject: `${created.subject} [a]`,
    });

    // Re-using the now-stale version must be rejected as an OCC conflict.
    await expect(
      adapter.updateTicketAtVersion(created.id, current.version, {
        subject: `${created.subject} [b]`,
      }),
    ).rejects.toBeInstanceOf(OccConflictError);

    // The OCC-safe wrapper re-reads and succeeds despite the stale start point.
    const resolved = await adapter.updateTicket(created.id, {
      subject: `${created.subject} [c]`,
    });
    expect(resolved.subject).toContain("[c]");
    expect(resolved.version).toBeGreaterThan(current.version);
  }, 60_000);
});
