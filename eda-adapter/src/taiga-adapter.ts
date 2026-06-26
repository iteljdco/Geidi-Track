import type { TaigaAdapterConfig } from "./config.ts";
import { OccConflictError, TaigaError } from "./errors.ts";

export interface Ticket {
  id: number;
  ref: number;
  subject: string;
  description: string | null;
  statusId: number | null;
  statusName: string | null;
  priorityId: number | null;
  severityId: number | null;
  /** Tag labels (Taiga returns `[label, color]` pairs; we surface the labels). */
  tags: string[];
  /** Idempotency key. Taiga shape: `[system, ref]`, e.g. `["eda", messageId]`. */
  externalReference: [string, string] | null;
  version: number;
  deepLink: string;
}

export interface CreateTicketInput {
  subject: string;
  description?: string;
  statusId?: number;
  priorityId?: number;
  severityId?: number;
  /** Tag labels, e.g. `["eda", "high"]`. */
  tags?: string[];
  /** Idempotency key set on create, e.g. `["eda", messageId]`. */
  externalReference?: [string, string];
}

export interface TicketPatch {
  subject?: string;
  description?: string;
  statusId?: number;
  priorityId?: number;
  severityId?: number;
  tags?: string[];
}

export interface IssueStatus {
  id: number;
  name: string;
  isClosed: boolean;
}

/** A named lookup row (priorities, severities) — `{ id, name }`. */
export interface NamedRef {
  id: number;
  name: string;
}

/** An issue custom-attribute definition (project-level). */
export interface CustomAttributeDef {
  id: number;
  name: string;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Smallest-usable Taiga adapter for the EDA pipeline.
 *
 * Surface: createTicket, updateTicket (OCC-safe), updateTicketAtVersion
 * (single attempt for callers holding a version), getTicket, listStatuses,
 * deepLink. Every request is wrapped with 429 backoff.
 */
export class TaigaAdapter {
  constructor(private readonly cfg: TaigaAdapterConfig) {}

  /** Stable web URL for a ticket, e.g. .../project/<slug>/issue/<ref>. */
  deepLink(ref: number): string {
    return `${this.cfg.webBaseUrl}/project/${this.cfg.projectSlug}/issue/${ref}`;
  }

  async createTicket(input: CreateTicketInput): Promise<Ticket> {
    const body: Record<string, unknown> = {
      project: this.cfg.projectId,
      subject: input.subject,
    };
    if (input.description !== undefined) body.description = input.description;
    if (input.statusId !== undefined) body.status = input.statusId;
    if (input.priorityId !== undefined) body.priority = input.priorityId;
    if (input.severityId !== undefined) body.severity = input.severityId;
    if (input.tags !== undefined) body.tags = input.tags;
    if (input.externalReference !== undefined) body.external_reference = input.externalReference;

    const { status, json, raw } = await this.request("POST", "/issues", body);
    if (status !== 201) throw new TaigaError(status, "create_ticket failed", json ?? raw);
    return this.toTicket(json);
  }

  async getTicket(id: number): Promise<Ticket> {
    const { status, json, raw } = await this.request("GET", `/issues/${id}`);
    if (status !== 200) throw new TaigaError(status, `get_ticket ${id} failed`, json ?? raw);
    return this.toTicket(json);
  }

  async listStatuses(): Promise<IssueStatus[]> {
    const { status, json, raw } = await this.request(
      "GET",
      `/issue-statuses?project=${this.cfg.projectId}`,
    );
    if (status !== 200) throw new TaigaError(status, "list_statuses failed", json ?? raw);
    return (json as Array<Record<string, unknown>>).map((s) => ({
      id: s.id as number,
      name: s.name as string,
      isClosed: Boolean(s.is_closed),
    }));
  }

  /** Project priorities (`GET /priorities?project=`), `{ id, name }`. */
  async listPriorities(): Promise<NamedRef[]> {
    return this.listNamed("priorities");
  }

  /** Project severities (`GET /severities?project=`), `{ id, name }`. */
  async listSeverities(): Promise<NamedRef[]> {
    return this.listNamed("severities");
  }

  private async listNamed(resource: "priorities" | "severities"): Promise<NamedRef[]> {
    const { status, json, raw } = await this.request(
      "GET",
      `/${resource}?project=${this.cfg.projectId}`,
    );
    if (status !== 200) throw new TaigaError(status, `list_${resource} failed`, json ?? raw);
    return (json as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as number,
      name: r.name as string,
    }));
  }

  /** Issue custom-attribute *definitions* for the project (`{ id, name }`). */
  async listCustomAttributeDefs(): Promise<CustomAttributeDef[]> {
    const { status, json, raw } = await this.request(
      "GET",
      `/issue-custom-attributes?project=${this.cfg.projectId}`,
    );
    if (status !== 200)
      throw new TaigaError(status, "list_custom_attribute_defs failed", json ?? raw);
    return (json as Array<Record<string, unknown>>).map((d) => ({
      id: d.id as number,
      name: d.name as string,
    }));
  }

  /**
   * Find an existing issue by its `external_reference` ref (the messageId).
   *
   * 6.9.0 LIMITATION: the `?external_reference=` list filter is NOT honored
   * server-side (it returns every project issue), so we do a bounded client-side
   * scan and match on `external_reference[1]`. `pageSize` caps the scan; the
   * idempotency window is the most-recent `pageSize` issues (default 200 — far
   * larger than any plausible same-key burst). Returns the first match or null.
   */
  async findByExternalReference(
    ref: string,
    system = "eda",
    pageSize = 200,
  ): Promise<Ticket | null> {
    const { status, json, raw } = await this.request(
      "GET",
      `/issues?project=${this.cfg.projectId}&order_by=-created_date&page_size=${pageSize}`,
    );
    if (status !== 200)
      throw new TaigaError(status, "find_by_external_reference failed", json ?? raw);
    const rows = (json as Array<Record<string, unknown>>) ?? [];
    for (const row of rows) {
      const er = this.parseExternalReference(row.external_reference);
      if (er && er[0] === system && er[1] === ref) return this.toTicket(row);
    }
    return null;
  }

  /**
   * Set issue custom-attribute *values*. The endpoint is OCC-versioned with its
   * OWN version (separate from the issue version), so we read the current CAV
   * version and merge. `values` is keyed by attribute-definition id. Retries on
   * its own version conflict up to maxRetries.
   */
  async setCustomAttributeValues(
    issueId: number,
    values: Record<number, string>,
  ): Promise<Record<string, string>> {
    let lastConflict: OccConflictError | undefined;
    for (let attempt = 0; attempt <= this.cfg.maxRetries; attempt++) {
      const cur = await this.getCustomAttributeValues(issueId);
      const merged: Record<string, string> = { ...cur.values };
      for (const [k, v] of Object.entries(values)) merged[String(k)] = v;

      const { status, json, raw } = await this.request(
        "PATCH",
        `/issues/custom-attributes-values/${issueId}`,
        { version: cur.version, attributes_values: merged },
      );
      if (status === 200) {
        return ((json as Record<string, unknown>).attributes_values as Record<string, string>) ?? {};
      }
      if (status === 400 && this.isVersionConflict(json)) {
        lastConflict = new OccConflictError(issueId, json);
        continue;
      }
      throw new TaigaError(status, `set_custom_attribute_values ${issueId} failed`, json ?? raw);
    }
    throw lastConflict ?? new OccConflictError(issueId);
  }

  /** Read issue custom-attribute values + their OCC version. */
  async getCustomAttributeValues(
    issueId: number,
  ): Promise<{ version: number; values: Record<string, string> }> {
    const { status, json, raw } = await this.request(
      "GET",
      `/issues/custom-attributes-values/${issueId}`,
    );
    if (status !== 200)
      throw new TaigaError(status, `get_custom_attribute_values ${issueId} failed`, json ?? raw);
    const j = json as Record<string, unknown>;
    return {
      version: j.version as number,
      values: (j.attributes_values as Record<string, string>) ?? {},
    };
  }

  /**
   * Add a comment to an issue. Taiga has no dedicated comment-create endpoint;
   * a comment is a PATCH on the issue carrying `{ comment }` (OCC-safe, like any
   * other field update). Read back via `listComments`.
   */
  async addComment(issueId: number, comment: string): Promise<Ticket> {
    let lastConflict: OccConflictError | undefined;
    for (let attempt = 0; attempt <= this.cfg.maxRetries; attempt++) {
      const current = await this.getTicket(issueId);
      const { status, json, raw } = await this.request("PATCH", `/issues/${issueId}`, {
        version: current.version,
        comment,
      });
      if (status === 200) return this.toTicket(json);
      if (status === 400 && this.isVersionConflict(json)) {
        lastConflict = new OccConflictError(issueId, json);
        continue;
      }
      throw new TaigaError(status, `add_comment ${issueId} failed`, json ?? raw);
    }
    throw lastConflict ?? new OccConflictError(issueId);
  }

  /** Read an issue's comments (from history), oldest→newest, empties dropped. */
  async listComments(issueId: number): Promise<string[]> {
    const { status, json, raw } = await this.request(
      "GET",
      `/history/issue/${issueId}?type=comment`,
    );
    if (status !== 200) throw new TaigaError(status, `list_comments ${issueId} failed`, json ?? raw);
    return ((json as Array<Record<string, unknown>>) ?? [])
      .map((h) => h.comment)
      .filter((c): c is string => typeof c === "string" && c.length > 0);
  }

  /**
   * Single PATCH at a known version. Throws OccConflictError if the server
   * reports a stale version. Useful when the caller already carries a version
   * (e.g. from an event payload) and wants to handle conflicts itself.
   */
  async updateTicketAtVersion(id: number, version: number, patch: TicketPatch): Promise<Ticket> {
    const body: Record<string, unknown> = { version };
    if (patch.subject !== undefined) body.subject = patch.subject;
    if (patch.description !== undefined) body.description = patch.description;
    if (patch.statusId !== undefined) body.status = patch.statusId;
    if (patch.priorityId !== undefined) body.priority = patch.priorityId;
    if (patch.severityId !== undefined) body.severity = patch.severityId;
    if (patch.tags !== undefined) body.tags = patch.tags;

    const { status, json, raw } = await this.request("PATCH", `/issues/${id}`, body);
    if (status === 200) return this.toTicket(json);
    if (status === 400 && this.isVersionConflict(json)) throw new OccConflictError(id, json);
    throw new TaigaError(status, `update_ticket ${id} failed`, json ?? raw);
  }

  /**
   * OCC-safe update: read the current version, patch, and on a version
   * conflict re-read and retry up to maxRetries (last-writer reconciliation).
   */
  async updateTicket(id: number, patch: TicketPatch): Promise<Ticket> {
    let lastConflict: OccConflictError | undefined;
    for (let attempt = 0; attempt <= this.cfg.maxRetries; attempt++) {
      const current = await this.getTicket(id);
      try {
        return await this.updateTicketAtVersion(id, current.version, patch);
      } catch (e) {
        if (e instanceof OccConflictError) {
          lastConflict = e;
          continue;
        }
        throw e;
      }
    }
    throw lastConflict ?? new OccConflictError(id);
  }

  private isVersionConflict(json: unknown): boolean {
    // An OCC conflict is a 400 whose error body carries a `version` key. Taiga
    // 6.9.0 returns it as a string ("The version doesn't match…"); other
    // versions may use string[]. Keying off the key's presence (rather than
    // matching the localized message) handles every shape and survives i18n.
    if (!json || typeof json !== "object") return false;
    const v = (json as Record<string, unknown>).version;
    return v !== undefined && v !== null;
  }

  private toTicket(rawInput: unknown): Ticket {
    const raw = (rawInput ?? {}) as Record<string, unknown>;
    const statusInfo = raw.status_extra_info as { name?: string } | undefined;
    return {
      id: raw.id as number,
      ref: raw.ref as number,
      subject: raw.subject as string,
      description: (raw.description as string | null) ?? null,
      statusId: (raw.status as number | null) ?? null,
      statusName: statusInfo?.name ?? null,
      priorityId: (raw.priority as number | null) ?? null,
      severityId: (raw.severity as number | null) ?? null,
      tags: this.parseTags(raw.tags),
      externalReference: this.parseExternalReference(raw.external_reference),
      version: raw.version as number,
      deepLink: this.deepLink(raw.ref as number),
    };
  }

  /** Taiga returns tags as `[[label, color], ...]`; surface just the labels. */
  private parseTags(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((t) => (Array.isArray(t) ? t[0] : t))
      .filter((t): t is string => typeof t === "string");
  }

  /** Normalize `external_reference` to a `[system, ref]` tuple or null. */
  private parseExternalReference(raw: unknown): [string, string] | null {
    if (Array.isArray(raw) && typeof raw[0] === "string" && typeof raw[1] === "string") {
      return [raw[0], raw[1]];
    }
    return null;
  }

  /** Issues a request and retries on HTTP 429 with backoff (Retry-After honored). */
  private async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown; raw: string }> {
    const url = this.cfg.apiBaseUrl + path;
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Application ${this.cfg.appToken}`,
          // Avoid HTTP/1.1 keep-alive connection-pool reuse stalls against the
          // nginx gateway: each call uses a fresh connection.
          Connection: "close",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

      if (res.status === 429 && attempt < this.cfg.maxRetries) {
        await sleep(this.retryAfterMs(res, attempt));
        continue;
      }

      const text = await res.text();
      let json: unknown = null;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      return { status: res.status, json, raw: text };
    }
  }

  private retryAfterMs(res: Response, attempt: number): number {
    const cap = this.cfg.maxBackoffMs;
    const header = res.headers.get("Retry-After");
    if (header) {
      const secs = Number(header);
      // Clamp to [0, cap]: a hostile/buggy upstream `Retry-After` (e.g. a huge
      // or negative value) must never wedge a worker. Malformed/HTTP-date
      // headers are NaN and fall through to bounded exponential backoff.
      if (Number.isFinite(secs)) return Math.min(Math.max(0, secs * 1000), cap);
    }
    return Math.min(this.cfg.backoffBaseMs * 2 ** attempt, cap);
  }
}
