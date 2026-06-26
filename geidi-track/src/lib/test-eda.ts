// C:\itel\geidi-track\src\lib\test-eda.ts
//
// Test EDA → Taiga ticket flow (design.md §8). Builds a sample
// ClassifiedEmailEvent and runs it through the cleared TaigaTicketSink, resolved
// THROUGH the registry (clientRef -> GET /api/resolve -> tokenRef dereferenced
// from this process's env). No new adapter logic — this reuses the exact path
// EDA uses in production. Idempotent: the messageId is stable per instance, so
// the adapter dedupes and re-clicking returns the same ticket.
import { TaigaError } from "@geidi/eda-taiga-adapter";
import { RegistryResolver, TaigaTicketSink, type ClassifiedEmailEvent } from "@geidi/eda-taiga-adapter/eda";
import { getInstance } from "./registry";

export interface TestEdaResult {
  ref: number;
  externalId: number;
  deepLink: string;
  status: string | null;
  message: string;
}

export type TestEdaOutcome =
  | { kind: "not_found" }
  | { kind: "error"; error: string }
  | { kind: "filed"; result: TestEdaResult };

// The CP's own base URL — RegistryResolver calls back into GET /api/resolve.
function cpBaseUrl(): string {
  const fromEnv = process.env.GEIDI_CP_BASE_URL?.replace(/\/+$/, "");
  return fromEnv && fromEnv.length > 0 ? fromEnv : "http://127.0.0.1:3000";
}

// A representative classified-email event. The messageId is namespaced + stable
// per instance so it can never collide with a real email and re-clicking dedupes.
function sampleEvent(clientRef: string, instanceId: string): ClassifiedEmailEvent {
  return {
    clientRef,
    subject: "[Geidi Track] Test EDA ticket",
    body:
      "Sample classified-email event filed from the Geidi Track control plane to " +
      "verify the EDA → Taiga ticket flow end to end. Safe to close.",
    messageId: `geidi-track-test-eda:${instanceId}`,
    priority: "normal",
    severity: "minor",
    sourceMailbox: "control-plane@geidi.local",
    classifierConfidence: 1,
  };
}

export async function runTestEdaTicket(id: string): Promise<TestEdaOutcome> {
  const inst = await getInstance(id);
  if (!inst) return { kind: "not_found" };

  // Same construction EDA uses: the registry resolver feeds the cleared sink.
  const sink = new TaigaTicketSink(new RegistryResolver(cpBaseUrl()));

  try {
    const r = await sink.createTicket(sampleEvent(inst.clientRef, inst.id));
    return {
      kind: "filed",
      result: {
        ref: r.ref,
        externalId: r.externalId,
        deepLink: r.deepLink,
        status: r.status,
        message: `Test ticket #${r.ref} is ready in Taiga.`,
      },
    };
  } catch (err) {
    // TaigaError carries an HTTP status from the tracker; other throws are
    // resolve/config/network failures. Never leak a token in the message.
    if (err instanceof TaigaError) {
      return { kind: "error", error: `Taiga API error (HTTP ${err.status}).` };
    }
    return { kind: "error", error: err instanceof Error ? err.message : "test-eda failed" };
  }
}
