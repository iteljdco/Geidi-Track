// Typed errors so callers can distinguish an OCC conflict (retryable) from a
// hard API failure.

export class TaigaError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(`[Taiga ${status}] ${message}`);
    this.name = "TaigaError";
  }
}

/**
 * Raised when an update is rejected because the issue `version` is stale.
 * Taiga reports this as HTTP 400 with `{"version": "..."}`; we surface it with
 * 409 semantics. `updateTicket()` catches this and reconciles automatically.
 */
export class OccConflictError extends TaigaError {
  constructor(
    public readonly issueId: number,
    body?: unknown,
  ) {
    super(409, `OCC version conflict on issue ${issueId}`, body);
    this.name = "OccConflictError";
  }
}
