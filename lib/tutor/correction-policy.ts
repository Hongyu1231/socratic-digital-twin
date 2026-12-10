import type { Evaluation, TutorEvaluationResult } from "@/lib/domain";

export const EXPLICIT_CORRECTION_CONFIDENCE = 0.85;
export const WRONG_ANSWER_BASIS_PROBE = "What evidence or case finding supports that statement?";
export const WRONG_ANSWER_REASSESSMENT = "Have another look at the records. What finding would help you reassess this?";

function isHighConfidenceWrong(result: Pick<Evaluation, "classification" | "confidence">) {
  return result.classification === "wrong" && result.confidence >= EXPLICIT_CORRECTION_CONFIDENCE;
}

export function shouldExplicitlyCorrect(
  current: Pick<TutorEvaluationResult, "classification" | "confidence" | "misconceptionKey">,
  previousEvaluations: Evaluation[],
  phaseOrder: number,
  correctionProbes = 1,
) {
  if (!isHighConfidenceWrong(current)) return false;
  const preceding = previousEvaluations.slice(-correctionProbes);
  return preceding.length === correctionProbes && preceding.every((previous) =>
    previous.phaseOrder === phaseOrder && !previous.isReflection && isHighConfidenceWrong(previous));
}

/**
 * The state machine owns the explicit verdict. A model-generated follow-up can
 * repeat the rejected claim as a hypothetical, so after a verdict only use a
 * trusted, deterministic support turn or a neutral reassessment question.
 */
export function buildStudentVisibleTutorReply(
  current: Pick<TutorEvaluationResult, "classification" | "confidence" | "misconceptionKey" | "nextQuestion">,
  previousEvaluations: Evaluation[],
  phaseOrder: number,
  options: { hasScriptedMove?: boolean; correctionProbes?: number; safeCorrectionFollowUp?: string } = {},
) {
  if (shouldExplicitlyCorrect(current, previousEvaluations, phaseOrder, options.correctionProbes)) {
    return `That statement is incorrect. ${options.safeCorrectionFollowUp?.trim() || WRONG_ANSWER_REASSESSMENT}`;
  }
  if (isHighConfidenceWrong(current) && !current.nextQuestion.trim()) return WRONG_ANSWER_BASIS_PROBE;
  return current.nextQuestion;
}
