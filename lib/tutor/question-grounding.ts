import type { CasePhase, PhaseTutorProgress, RubricCriterion } from "@/lib/domain";
import { phaseCriteria } from "@/lib/tutor/criteria";
import { hasAskedQuestion } from "@/lib/tutor/questions";

const timeAmount = "(?:\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
const intervalPattern = new RegExp(`\\b${timeAmount}(?:[ -](?:to|–|-)[ -]?${timeAmount})?\\s*[- ]?\\s*(?:days?|weeks?|months?|years?)\\b`, "gi");
const normaliseInterval = (value: string) => value.toLowerCase().replace(/[-\s]+/g, " ").trim();

/** Only the current teaching source can require a precise clinical interval.
 * Student proposals and old tutor questions cannot turn an invented interval
 * into a new requirement on the next turn. */
export function hasUnsupportedTiming(question: string, source: string): boolean {
  const authorised = new Set((source.match(intervalPattern) ?? []).map(normaliseInterval));
  const intervals = question.match(intervalPattern) ?? [];
  if (intervals.some((interval) => !authorised.has(normaliseInterval(interval)))) return true;
  const demandsPrecision = /\b(?:exact|precise|specific|fixed)\b.{0,65}\b(?:timetabl\w*|timing|interval|months?|weeks?|days?)\b|\b(?:how many|number of)\s+(?:months?|weeks?|days?)\b/i.test(question);
  const requestedUnits = question.match(/\b(?:days?|weeks?|months?|years?)\b/gi) ?? [];
  return demandsPrecision && (authorised.size === 0 || requestedUnits.some((unit) =>
    ![...authorised].some((interval) => interval.replace(/s$/, "").endsWith(unit.toLowerCase().replace(/s$/, "")))));
}

export function phaseQuestionSource(phase: CasePhase, target?: RubricCriterion): string {
  return [phase.goal, ...(phase.tutorGuidance ?? []), ...phase.exampleQuestions,
    ...(target ? [target.text, target.revealText ?? ""]
      : phaseCriteria(phase).flatMap((point) => [point.text, point.revealText ?? ""]))].join(" ");
}

const mechanicalTopics = [
  /\bbond(?:ing|ed)?\b/i, /\b(?:tube|bracket)s?\b/i, /\bsprings?\b/i,
  /\barchwires?\b/i, /\b(?:miniscrews?|TADs?)\b/i, /\bcantilevers?\b/i,
  /\bpiggyback\b/i,
];

/** A tooth-position/space question must not silently become an appliance or
 * bonding-sequence task. Check the target itself, rather than broad faculty
 * notes which may mention the mechanics of later treatment. */
export function hasOffTargetMechanics(question: string, target: RubricCriterion): boolean {
  const source = `${target.text} ${target.revealText ?? ""}`;
  if (mechanicalTopics.some((topic) => topic.test(question) && !topic.test(source))) return true;
  const asksSequence = /\b(?:bond\w*|treat\w*|upright\w*|extract\w*)\b.{0,35}\bfirst\b|\bfirst\b.{0,35}\b(?:bond\w*|treat\w*|upright\w*|extract\w*)\b/i.test(question);
  return asksSequence && !/\b(?:sequence|sequencing|stages?|order of|first\b.{0,40}\bthen)\b/i.test(source);
}

const words = (value: string) => new Set(value.toLowerCase().match(/[a-z0-9]+/g)?.filter((word) =>
  word.length > 3 && !new Set(["which", "what", "that", "this", "with", "from", "their", "them", "would", "should", "molar", "molars", "second", "records"]).has(word)) ?? []);

/** Prefer a clinician-authored question about the missing point. This is a
 * fail-closed question replacement; it never changes the evaluation or score. */
export function targetedAuthoredQuestion(phase: CasePhase, target: RubricCriterion, askedQuestions: string[] = []): string | undefined {
  const targetWords = words(`${target.text} ${target.revealText ?? ""}`);
  return phase.exampleQuestions
    .map((question, index) => ({ question, index, score: [...words(question)].filter((word) => targetWords.has(word)).length }))
    .filter(({ question, score }) => score > 0 && !hasAskedQuestion(question, askedQuestions)
      && !hasUnsupportedTiming(question, phaseQuestionSource(phase, target)))
    .sort((left, right) => right.score - left.score || left.index - right.index)[0]?.question;
}

export function groundFollowUpQuestion(input: {
  phase: CasePhase; progress: PhaseTutorProgress; question: string;
  targetCriterionId?: string | null; askedQuestions: string[];
}): { question: string; targetCriterionId: string } | null {
  const { phase, progress, question, targetCriterionId, askedQuestions } = input;
  const remaining = phaseCriteria(phase).filter((criterion) => !progress.criteriaMet.includes(criterion.id));
  if (!remaining.length) return null;
  const target = remaining.find((criterion) => criterion.id === targetCriterionId);
  const invalidTarget = Boolean(targetCriterionId) && !target;
  const point = target ?? remaining[0];
  if (!invalidTarget && !hasUnsupportedTiming(question, phaseQuestionSource(phase, point))
    && !hasOffTargetMechanics(question, point)) return null;
  const replacement = targetedAuthoredQuestion(phase, point, askedQuestions)
    ?? "Which part of the supplied records would help you check the remaining uncertainty?";
  return { question: replacement, targetCriterionId: point.id };
}
