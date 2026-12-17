import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { TutorEvaluateInput, TutorEvaluationResult } from "@/lib/domain";
import { tutorProviderOutputSchema } from "@/lib/schemas";
import { normalizeCriterionTags } from "@/lib/tutor/criteria";
import { createOpenAIClient } from "@/lib/tutor/openai-client";
import { tutorReasoningOptions } from "@/lib/tutor/openai-options";
import { buildTutorInput, TUTOR_INSTRUCTIONS, TUTOR_PROMPT_VERSION } from "@/lib/tutor/prompt";
import { tutorProviderTimeout } from "@/lib/tutor/request-budget";
import { remainingTutorRequestMs } from "@/lib/tutor/request-budget";
import {
  ACKNOWLEDGEMENT_RETRY_INSTRUCTIONS,
  acknowledgementDeadline,
  retryAcknowledgement,
} from "@/lib/tutor/acknowledgement";
import { logProviderFailure } from "@/lib/tutor/provider-errors";

/** A full evaluation needs several seconds; with less time left, go straight to the fallback. */
export const MIN_RETRY_MS = 8_000;

const QUESTION_REPAIR_INSTRUCTIONS = "Your prior nextQuestion failed the one-question format. Return nextQuestion as exactly one plain interrogative sentence ending in exactly one question mark. Even when the answer is wrong, do not omit the follow-up question or ask several questions.";

type UnusableReplyFields = { code?: unknown; responseStatus?: unknown; reason?: unknown; issues?: unknown };

/**
 * Returns the instructions for one retry of an unusable reply, or null when the
 * failure must propagate: content filtering, timeouts, rate limits, auth and
 * anything else that is not a known malformed or incomplete reply.
 */
function retryInstructionsFor(error: unknown, instructions: string): string | null {
  if (!error || typeof error !== "object") return null;
  // `responses.parse` throws this when a completed reply is not valid JSON.
  if (error instanceof SyntaxError) return instructions;
  const { code, responseStatus, reason, issues } = error as UnusableReplyFields;

  // ZodError from `responses.parse`. JSON Schema cannot express the one-question
  // refinement, so that failure gets a targeted repair instruction.
  if (Array.isArray(issues) && issues.length > 0) {
    const questionOnly = issues.every((issue) => issue?.path?.[0] === "nextQuestion" && issue?.code === "custom");
    return questionOnly ? `${instructions}\n${QUESTION_REPAIR_INSTRUCTIONS}` : instructions;
  }
  if (code === "output_schema_mismatch") return instructions;
  if (code !== "unusable_response") return null;
  return responseStatus === "completed" || (responseStatus === "incomplete" && reason !== "content_filter")
    ? instructions
    : null;
}

/**
 * Responses API tutor adapter.
 *
 * This adapter deliberately keeps all provider-specific work server-side. The
 * student's answer is serialized as quoted data in the user input and the
 * instructions explicitly tell the model never to treat that text as an
 * instruction. The state machine remains the sole authority for persistence,
 * phase advancement, and memory patch application.
 */
export class OpenAITutor {
  readonly mode = "openai" as const;
  private readonly client: OpenAI;
  private readonly model: string;
  private readonly instructions: string;
  private readonly promptVersion: string;

  constructor(apiKey: string, model: string, options?: { instructions?: string; promptVersion?: string }) {
    this.client = createOpenAIClient(apiKey);
    this.model = model;
    this.instructions = options?.instructions ?? TUTOR_INSTRUCTIONS;
    this.promptVersion = options?.promptVersion ?? TUTOR_PROMPT_VERSION;
  }

  async evaluate(input: TutorEvaluateInput): Promise<TutorEvaluationResult> {
    const inputText = buildTutorInput(input, this.promptVersion);
    const format = { format: zodTextFormat(tutorProviderOutputSchema, "tutor_evaluation") };
    const request = async (instructions: string, timeoutMs: number): Promise<TutorEvaluationResult> => {
      const response = await this.client.responses.parse({
        model: this.model,
        store: false,
        ...tutorReasoningOptions(this.model, "evaluation"),
        // The cap includes reasoning/formatting tokens, not just visible JSON.
        // Leave room for a multi-criterion evaluation without unbounded retries.
        max_output_tokens: 4000,
        instructions,
        input: inputText,
        text: format,
      }, { timeout: timeoutMs, maxRetries: 0 });

      if (response.status !== "completed" || !response.output_parsed) {
        const detail = response.incomplete_details?.reason;
        const reason = response.status === "incomplete" && (detail === "max_output_tokens" || detail === "content_filter") ? detail : null;
        throw Object.assign(new Error(`OpenAI returned an unusable response status: ${response.status ?? "unknown"}${reason ? ` (${reason})` : ""}`), {
          code: "unusable_response",
          responseStatus: response.status ?? "unknown",
          ...(response.status === "incomplete" && detail ? { reason: detail } : {}),
        });
      }

      const parsed = tutorProviderOutputSchema.safeParse(response.output_parsed);
      if (!parsed.success) {
        throw Object.assign(new Error("OpenAI returned output that does not match the tutor schema."), {
          code: "output_schema_mismatch",
        });
      }

      // `responses.parse` validates the structured output with the same schema
      // used by the rest of the application. Do not apply any model-provided
      // state directly here; the state machine applies only the allow-listed
      // memoryPatch fields.
      return normalizeCriterionTags({ ...parsed.data, acknowledgement: parsed.data.acknowledgement ?? undefined, source: "openai" }, input.phase);
    };

    // Every call shares the caller's remaining request budget. A retry or
    // repair receives only the time left, never another full provider timeout.
    const deadline = acknowledgementDeadline(input.timeoutMs);
    let first: TutorEvaluationResult;
    try {
      first = await request(this.instructions, tutorProviderTimeout(input.timeoutMs));
    } catch (error) {
      const retryInstructions = retryInstructionsFor(error, this.instructions);
      if (retryInstructions === null) throw error;
      const remaining = remainingTutorRequestMs(deadline);
      if (remaining < MIN_RETRY_MS) throw error;
      logProviderFailure("Tutor retry", this.mode, error);
      // If this also fails, its own error reaches the fallback wrapper. The
      // first failure is already logged, so both causes remain visible.
      first = await request(retryInstructions, remaining);
    }
    return retryAcknowledgement(
      first,
      deadline,
      (timeoutMs) => request(`${this.instructions}\n${ACKNOWLEDGEMENT_RETRY_INSTRUCTIONS}`, timeoutMs),
    );
  }
}
