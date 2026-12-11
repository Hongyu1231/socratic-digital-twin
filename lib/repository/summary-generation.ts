export type SummaryGenerationStatus = "pending" | "ready" | "failed";

type SessionSummaryRow = {
  status?: unknown;
  summary_generation_status?: unknown;
};

type SummaryContext = Record<string, unknown> | null | undefined;

type SummaryJobRow = {
  status?: unknown;
} | null | undefined;

function readStatus(value: unknown): SummaryGenerationStatus | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return normalized === "pending" || normalized === "ready" || normalized === "failed"
    ? normalized
    : null;
}

function contextStatus(context: SummaryContext): SummaryGenerationStatus | null {
  if (!context || typeof context !== "object" || Array.isArray(context)) return null;
  return readStatus(context.summaryGenerationStatus ?? context.summary_generation_status);
}

/**
 * Resolve the display state for optional summary enhancement.
 *
 * The database column and terminal queue state are authoritative.  The
 * context value is retained only as a compatibility fallback for records that
 * predate the dedicated status column, so a stale context `pending` cannot
 * hide a completed or failed job.
 */
export function summaryGenerationStatus(
  sessionRow: SessionSummaryRow,
  context: SummaryContext,
  jobRow: SummaryJobRow,
): SummaryGenerationStatus {
  if (sessionRow.status !== "completed") return "ready";

  const databaseStatus = readStatus(sessionRow.summary_generation_status);
  const queueStatus = typeof jobRow?.status === "string" ? jobRow.status.trim().toLowerCase() : null;

  if (databaseStatus === "ready" || databaseStatus === "failed") return databaseStatus;

  if (queueStatus === "completed" || queueStatus === "succeeded" || queueStatus === "ready") return "ready";
  if (queueStatus === "failed") return "failed";

  if (databaseStatus === "pending") return "pending";

  if (queueStatus === "pending" || queueStatus === "queued" || queueStatus === "processing" || queueStatus === "retrying") {
    return "pending";
  }

  const legacyContextStatus = contextStatus(context);
  if (legacyContextStatus) return legacyContextStatus;
  return context?.summary ? "ready" : "pending";
}
