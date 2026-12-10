import type { CasePhase, PhaseTutorProgress } from "@/lib/domain";
import { phaseCriteria } from "@/lib/tutor/criteria";
import { hasAskedQuestion } from "@/lib/tutor/questions";

/**
 * Respect a phase's explicit, clinician-authored end-position-before-mechanics
 * instruction. This only steers a question; it never awards criterion credit.
 */
export function enforceEndPositionFirst({ phase, progress, answer, proposedQuestion, askedQuestions }: {
  phase: CasePhase;
  progress: PhaseTutorProgress;
  answer: string;
  proposedQuestion: string;
  askedQuestions: string[];
}): { question: string; targetCriterionId: string } | null {
  const guidance = (phase.tutorGuidance ?? []).join(" ");
  if (!/(?:end position|final tooth positions).{0,80}before (?:discussing )?mechanics/i.test(guidance)) return null;
  const criterion = phaseCriteria(phase).find((item) => /end point.*works backwards/i.test(item.text));
  if (!criterion || progress.criteriaMet.includes(criterion.id) || progress.completed) return null;
  // Do not impose this case rule on unrelated answers or on a question that
  // already asks the learner to visualise their desired final position.
  const mechanics = /\b(?:mechanics?|springs?|cantilevers?|piggyback|archwires?|tads?|miniscrews?)\b/i;
  if (!mechanics.test(`${answer} ${proposedQuestion}`)) return null;
  if (/(?:end (?:up|of treatment)|final (?:tooth )?positions?|end position)/i.test(proposedQuestion)) return null;

  const questions = phase.exampleQuestions.filter((question) => /(?:end (?:up|of treatment)|final (?:tooth )?positions?|end position)/i.test(question));
  const question = questions.find((candidate) => !hasAskedQuestion(candidate, askedQuestions));
  // Do not manufacture facts or endlessly repeat a previously asked question.
  return question ? { question, targetCriterionId: criterion.id } : null;
}
