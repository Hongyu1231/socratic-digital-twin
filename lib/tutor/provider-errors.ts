import type { TutorProvider } from "@/lib/tutor/provider-config";

type ProviderErrorFields = {
  status?: unknown;
  code?: unknown;
  type?: unknown;
  responseStatus?: unknown;
  reason?: unknown;
  requestID?: unknown;
  _request_id?: unknown;
  request_id?: unknown;
  issues?: unknown;
};

export function safeProviderLogLabel(value: unknown, maxLength = 100): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength && /^[\w./:-]+$/.test(trimmed)
    ? trimmed
    : undefined;
}

export function providerFailureDetails(provider: TutorProvider, error: unknown) {
  const fields = error && typeof error === "object" ? error as ProviderErrorFields : undefined;
  const status = fields?.status;
  const requestId = fields?.requestID ?? fields?._request_id ?? fields?.request_id;
  const model = provider === "openai"
    ? process.env.OPENAI_MODEL
    : provider === "claude" ? process.env.CLAUDE_MODEL : undefined;
  const allowedFields = new Set(["acknowledgement", "targetCriterionId", "answerCriterionId", "criteriaMet", "classification", "confidence", "reasoningGap", "misconceptionKey", "strategy", "feedback", "nextQuestion", "memoryPatch"]);
  const validationIssues = Array.isArray(fields?.issues) ? fields.issues.slice(0, 8).flatMap((issue) => {
    if (!issue || typeof issue !== "object") return [];
    const path = Array.isArray(issue.path) ? issue.path[0] : undefined;
    const code = safeProviderLogLabel(issue.code, 40);
    return typeof path === "string" && allowedFields.has(path) && code ? [{ field: path, code }] : [];
  }) : [];

  return {
    provider,
    ...(safeProviderLogLabel(model) ? { model: safeProviderLogLabel(model) } : {}),
    errorType: error instanceof Error ? safeProviderLogLabel(error.name, 60) ?? "Error" : "unknown",
    ...(typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
      ? { status }
      : {}),
    ...(safeProviderLogLabel(fields?.code, 80) ? { code: safeProviderLogLabel(fields?.code, 80) } : {}),
    ...(safeProviderLogLabel(fields?.type, 80) ? { type: safeProviderLogLabel(fields?.type, 80) } : {}),
    ...(safeProviderLogLabel(fields?.responseStatus, 40) ? { responseStatus: safeProviderLogLabel(fields?.responseStatus, 40) } : {}),
    ...(safeProviderLogLabel(fields?.reason, 80) ? { reason: safeProviderLogLabel(fields?.reason, 80) } : {}),
    ...(safeProviderLogLabel(requestId, 120) ? { requestId: safeProviderLogLabel(requestId, 120) } : {}),
    ...(validationIssues.length ? { validationIssues } : {}),
  };
}

/** Log provider metadata only. Exception messages can contain learner input. */
export function logProviderFailure(event: string, provider: TutorProvider, error: unknown) {
  console.error(event, providerFailureDetails(provider, error));
}
