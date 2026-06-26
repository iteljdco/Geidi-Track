// EDA's classified-email event — the input to the adapter port.
// Shape per DESIGN.md §5.2: client, priority, severity, subject, body,
// message_id, plus provenance (source_mailbox, classifier_confidence).
//
// This is EDA's contract, not Taiga's; the Taiga binding maps it onto a Taiga
// issue. Other bindings (Plane/Xero/Teams/webhook) consume the same event.
export interface ClassifiedEmailEvent {
  /** Which client/instance this email routes to (registry key once the CP exists). */
  clientRef: string;
  /** Becomes the ticket subject. */
  subject: string;
  /** Becomes the ticket description (body of the email). */
  body: string;
  /** Stable email id — the intended idempotency/dedupe key (DESIGN §5.2). */
  messageId: string;
  /** Classifier outputs (labels). Native priority/severity id mapping is deferred. */
  priority?: string;
  severity?: string;
  /** Provenance carried onto every EDA-fed ticket (§6.5). */
  sourceMailbox?: string;
  classifierConfidence?: number;
}
