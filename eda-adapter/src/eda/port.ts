import type { ClassifiedEmailEvent } from "./event.ts";

/** What the adapter returns to EDA after filing a ticket. */
export interface TicketResult {
  /** Which EDA binding handled it, e.g. "taiga". */
  binding: string;
  /** Tracker-native id (Taiga issue id). */
  externalId: number;
  /** Human-facing reference (Taiga issue ref). */
  ref: number;
  /** Resolved status name, if known. */
  status: string | null;
  /** Deep-link returned to EDA (DESIGN §5.2: composed from ref + slug). */
  deepLink: string;
}

/**
 * EDA's adapter port. The Taiga binding is one implementation; Plane/Xero/
 * Teams/webhook are others (OQ-8: tracker-agnostic, bindings coexist). EDA
 * dispatches a classified email to whichever binding(s) are active and gets a
 * deep-link back.
 */
export interface TicketSink {
  readonly binding: string;
  createTicket(event: ClassifiedEmailEvent): Promise<TicketResult>;
}
