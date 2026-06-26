import { type CreateTicketInput, type NamedRef, TaigaAdapter } from "../index.ts";
import type { ClassifiedEmailEvent } from "./event.ts";
import type { TicketResult, TicketSink } from "./port.ts";
import type { InstanceResolver } from "./resolver.ts";

/** Idempotency system tag stored as `external_reference[0]`. */
const EXTERNAL_REFERENCE_SYSTEM = "eda";
/** Base tag applied to every EDA-filed ticket. */
const EDA_TAG = "eda";

/** The three EDA provenance custom-attribute definition names (project-level). */
const CA_SOURCE_MAILBOX = "source_mailbox";
const CA_CLASSIFIER_CONFIDENCE = "classifier_confidence";
const CA_MESSAGE_ID = "message_id";

/**
 * The Taiga binding of EDA's adapter port: classified email → Taiga issue →
 * deep-link. Imports the Taiga adapter through its package entry (`../index.ts`
 * — in the EDA monorepo this is `@geidi/eda-taiga-adapter`).
 *
 * Mapping (probed against Taiga 6.9.0):
 *  - priority/severity label → native id, resolved case-insensitively by name
 *    from `/priorities` and `/severities`; no match ⇒ left unset (project
 *    default), never crashes.
 *  - tags[] — `["eda", <priority label?>]`.
 *  - external_reference = `["eda", messageId]` — the native idempotency key.
 *  - custom attributes source_mailbox / classifier_confidence / message_id —
 *    set as issue custom-attribute *values* keyed by definition id (the bot
 *    sets values; the definitions are provisioned out-of-band by an admin).
 *  - status omitted ⇒ issue lands in the project default (Intake New/Untriaged).
 *
 * Dedupe: `createTicket` searches by `external_reference` first and returns the
 * existing ticket (no duplicate) when the messageId was already filed.
 */
export class TaigaTicketSink implements TicketSink {
  readonly binding = "taiga";

  constructor(private readonly resolver: InstanceResolver) {}

  async createTicket(event: ClassifiedEmailEvent): Promise<TicketResult> {
    const cfg = await this.resolver.resolve(event.clientRef);
    const taiga = new TaigaAdapter(cfg);

    // Idempotency: if this messageId was already filed, return the existing
    // ticket rather than creating a duplicate.
    const existing = await taiga.findByExternalReference(event.messageId, EXTERNAL_REFERENCE_SYSTEM);
    if (existing) return this.toResult(existing);

    // Resolve native priority/severity ids by name (case-insensitive); leave
    // unset on no-match so the project default applies.
    const [priorities, severities] = await Promise.all([
      taiga.listPriorities(),
      taiga.listSeverities(),
    ]);
    const priorityId = this.resolveByName(priorities, event.priority);
    const severityId = this.resolveByName(severities, event.severity);

    const ticket = await taiga.createTicket(this.toCreateInput(event, priorityId, severityId));

    // Set provenance custom-attribute *values* (best-effort: only the defs that
    // exist on the project are written; the bot has modify_issue, not admin).
    await this.setProvenance(taiga, ticket.id, event);

    // Re-read so the result reflects the custom-attribute write (issue version)
    // and any server-normalized fields.
    const refreshed = await taiga.getTicket(ticket.id);
    return this.toResult(refreshed);
  }

  private toCreateInput(
    event: ClassifiedEmailEvent,
    priorityId: number | undefined,
    severityId: number | undefined,
  ): CreateTicketInput {
    const tags = [EDA_TAG];
    if (event.priority) tags.push(event.priority.toLowerCase());

    const input: CreateTicketInput = {
      subject: event.subject,
      description: this.composeDescription(event),
      tags,
      externalReference: [EXTERNAL_REFERENCE_SYSTEM, event.messageId],
    };
    if (priorityId !== undefined) input.priorityId = priorityId;
    if (severityId !== undefined) input.severityId = severityId;
    return input;
  }

  /** Write the three EDA provenance custom attributes, when their defs exist. */
  private async setProvenance(
    taiga: TaigaAdapter,
    issueId: number,
    event: ClassifiedEmailEvent,
  ): Promise<void> {
    const defs = await taiga.listCustomAttributeDefs();
    const idByName = new Map(defs.map((d) => [d.name, d.id]));

    const values: Record<number, string> = {};
    const set = (name: string, value: string | undefined) => {
      const id = idByName.get(name);
      if (id !== undefined && value !== undefined && value !== "") values[id] = value;
    };
    set(CA_SOURCE_MAILBOX, event.sourceMailbox);
    set(
      CA_CLASSIFIER_CONFIDENCE,
      event.classifierConfidence !== undefined ? String(event.classifierConfidence) : undefined,
    );
    // message_id is always present (it is the idempotency key).
    set(CA_MESSAGE_ID, event.messageId);

    if (Object.keys(values).length > 0) {
      await taiga.setCustomAttributeValues(issueId, values);
    }
  }

  /** Case-insensitive name → id; undefined label or no match ⇒ undefined. */
  private resolveByName(rows: NamedRef[], label: string | undefined): number | undefined {
    if (!label || !label.trim()) return undefined;
    const want = label.trim().toLowerCase();
    const hit = rows.find((r) => r.name.toLowerCase() === want);
    return hit?.id;
  }

  private toResult(ticket: {
    id: number;
    ref: number;
    statusName: string | null;
    deepLink: string;
  }): TicketResult {
    return {
      binding: this.binding,
      externalId: ticket.id,
      ref: ticket.ref,
      status: ticket.statusName,
      deepLink: ticket.deepLink,
    };
  }

  private composeDescription(e: ClassifiedEmailEvent): string {
    // Native fields (priority/severity/tags/custom-attrs) now carry the
    // structured data; the description keeps a human-readable provenance footer
    // so the email body and origin are never lost even if a field is unmapped.
    return [
      e.body,
      "",
      "---",
      "Filed by EDA (Taiga binding).",
      `priority: ${e.priority ?? "n/a"} · severity: ${e.severity ?? "n/a"}`,
      `source_mailbox: ${e.sourceMailbox ?? "n/a"}`,
      `classifier_confidence: ${e.classifierConfidence ?? "n/a"}`,
      `message_id: ${e.messageId}`,
    ].join("\n");
  }
}
