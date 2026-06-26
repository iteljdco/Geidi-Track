import { describe, expect, test } from "bun:test";
import type { ClassifiedEmailEvent } from "../src/eda/index.ts";
import { getActiveTicketSink } from "../src/eda/index.ts";
import { loadConfigFromEnv, TaigaAdapter } from "../src/index.ts";

// ONE comprehensive live end-to-end proof of the EDA → Taiga binding:
// mapped creation (priority/severity/tags/custom-attrs), update (OCC),
// comment + status change, dedupe (same messageId → same ticket), deep link.
//
// CI-safe: skips unless the binding is enabled (EDA_TAIGA_ENABLED=true) AND a
// token is present — matching the existing guard in e2e.test.ts.
const LIVE = getActiveTicketSink(process.env) !== null && Boolean(process.env.TAIGA_APP_TOKEN);
const liveSuite = LIVE ? describe : describe.skip;

liveSuite("EDA Taiga binding — comprehensive E2E (live instance)", () => {
  test(
    "mapped create → update → comment+status → dedupe → deep link",
    async () => {
      const sink = getActiveTicketSink(process.env);
      expect(sink).not.toBeNull();

      // A raw adapter for read-back assertions + update/comment/status steps.
      const taiga = new TaigaAdapter(loadConfigFromEnv());

      const messageId = `<eda-e2e-${Date.now()}@geidi.test>`;
      const event: ClassifiedEmailEvent = {
        clientRef: "acme",
        subject: `EDA E2E — VPN down ${Date.now()}`,
        body: "User reports the office VPN has been down since 08:00.",
        messageId,
        priority: "high", // → priority id (case-insensitive name match)
        severity: "normal", // → severity id
        sourceMailbox: "support@acme.example",
        classifierConfidence: 0.94,
      };

      // Resolve expected native ids the same way the binding does.
      const [priorities, severities, caDefs] = await Promise.all([
        taiga.listPriorities(),
        taiga.listSeverities(),
        taiga.listCustomAttributeDefs(),
      ]);
      const expectPriorityId = priorities.find((p) => p.name.toLowerCase() === "high")?.id;
      const expectSeverityId = severities.find((s) => s.name.toLowerCase() === "normal")?.id;
      expect(expectPriorityId).toBeGreaterThan(0);
      expect(expectSeverityId).toBeGreaterThan(0);

      const caByName = new Map(caDefs.map((d) => [d.name, d.id]));
      expect(caByName.has("source_mailbox")).toBe(true);
      expect(caByName.has("classifier_confidence")).toBe(true);
      expect(caByName.has("message_id")).toBe(true);

      // ---- 1. MAPPED CREATION ---------------------------------------------
      const created = await sink!.createTicket(event);
      expect(created.binding).toBe("taiga");
      expect(created.externalId).toBeGreaterThan(0);
      expect(created.ref).toBeGreaterThan(0);

      // Deep link shape (5).
      expect(created.deepLink).toContain(`/issue/${created.ref}`);
      expect(created.deepLink).toMatch(/^https?:\/\/.+\/project\/.+\/issue\/\d+$/);
      console.error("E2E deep link:", created.deepLink);

      // Read the issue back from the API and assert mapped fields are set.
      const issue = await taiga.getTicket(created.externalId);
      expect(issue.priorityId).toBe(expectPriorityId!);
      expect(issue.severityId).toBe(expectSeverityId!);
      expect(issue.tags).toContain("eda");
      expect(issue.tags).toContain("high");
      expect(issue.externalReference).toEqual(["eda", messageId]);

      // Custom-attribute VALUES read back.
      const cav = await taiga.getCustomAttributeValues(created.externalId);
      expect(cav.values[String(caByName.get("source_mailbox"))]).toBe("support@acme.example");
      expect(cav.values[String(caByName.get("classifier_confidence"))]).toBe("0.94");
      expect(cav.values[String(caByName.get("message_id"))]).toBe(messageId);

      // ---- 2. UPDATE (OCC) ------------------------------------------------
      const beforeUpdate = await taiga.getTicket(created.externalId);
      const newSubject = `${beforeUpdate.subject} [triaged]`;
      const updated = await taiga.updateTicket(created.externalId, { subject: newSubject });
      expect(updated.subject).toBe(newSubject);
      expect(updated.version).toBeGreaterThan(beforeUpdate.version);

      // ---- 3. COMMENT + STATUS CHANGE -------------------------------------
      const statuses = await taiga.listStatuses();
      const current = await taiga.getTicket(created.externalId);
      const target = statuses.find((s) => s.id !== current.statusId) ?? statuses[0];
      const movedStatus = await taiga.updateTicket(created.externalId, { statusId: target.id });
      expect(movedStatus.statusId).toBe(target.id);

      const commentText = `Triaged by EDA E2E at ${Date.now()}`;
      await taiga.addComment(created.externalId, commentText);
      const comments = await taiga.listComments(created.externalId);
      expect(comments).toContain(commentText);

      // ---- 4. DEDUPE ------------------------------------------------------
      // Re-file the SAME messageId. The binding must return the SAME ticket,
      // not create a second issue.
      const dup = await sink!.createTicket({ ...event, subject: `${event.subject} (resend)` });
      expect(dup.externalId).toBe(created.externalId);
      expect(dup.ref).toBe(created.ref);

      // Verify exactly ONE issue carries this external_reference.
      const matchCount = await countByExternalReference(taiga, messageId);
      expect(matchCount).toBe(1);

      console.error(
        `E2E proven: ref=${created.ref} priority=${issue.priorityId} severity=${issue.severityId} ` +
          `tags=[${issue.tags.join(",")}] dedupe=1`,
      );
    },
    120_000,
  );
});

/**
 * Count project issues whose external_reference[1] === messageId. The 6.9.0
 * `?external_reference=` filter is not honored server-side, so this scans the
 * project and matches client-side (the same limitation the binding documents).
 */
async function countByExternalReference(taiga: TaigaAdapter, messageId: string): Promise<number> {
  // findByExternalReference returns the first match; to *count* we re-scan via
  // the same code path repeatedly is wasteful, so do a direct bounded scan here.
  const cfg = loadConfigFromEnv();
  const res = await fetch(
    `${cfg.apiBaseUrl}/issues?project=${cfg.projectId}&order_by=-created_date&page_size=200`,
    { headers: { Authorization: `Application ${cfg.appToken}`, Connection: "close" } },
  );
  const rows = (await res.json()) as Array<{ external_reference?: unknown }>;
  return rows.filter(
    (r) => Array.isArray(r.external_reference) && r.external_reference[1] === messageId,
  ).length;
}
