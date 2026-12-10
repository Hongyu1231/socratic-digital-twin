import { describe, expect, it } from "vitest";
import type { CasePhase, PhaseTutorProgress } from "@/lib/domain";
import { enforceEndPositionFirst } from "@/lib/tutor/end-position-order";

const phase: CasePhase = {
  id: "phase-6", caseId: "molar", order: 6, title: "Review the plan", goal: "Review the plan",
  starterQuestion: "What challenges do you anticipate?",
  rubric: [
    { id: "sm1-6.1", text: "Describes the end point and works backwards from it: where each molar, premolar and canine ends up, and the movements needed to get there." },
    { id: "sm1-6.2", text: "States a reassessment checkpoint for each second molar and what triggers the fallback." },
  ],
  tutorGuidance: ["Prompt the student to describe final tooth positions before mechanics."],
  exampleQuestions: ["Where will each lower molar end up at the end of treatment?", "How would you explain the risks?"],
};
const progress: PhaseTutorProgress = { criteriaMet: [], bestClassification: "partial", noProgressCount: 0, supportLevel: 0, awaitingApplication: false, completedWithSupport: false, completed: false };
const input = { phase, progress, answer: "I'd expect some challenges with the uprighting springs", proposedQuestion: "What side effects can springs cause?", askedQuestions: [] as string[] };

describe("clinician-authored end-position ordering", () => {
  it("redirects premature mechanics to the authored end-position question", () => {
    expect(enforceEndPositionFirst(input)).toEqual({ question: phase.exampleQuestions[0], targetCriterionId: "sm1-6.1" });
  });
  it("handles the actual Molar Case 1 guidance and its broad opening question", () => {
    expect(enforceEndPositionFirst({
      ...input,
      phase: { ...phase, tutorGuidance: ["Ask the student to describe the end position of the teeth before discussing mechanics."] },
      askedQuestions: ["Picture the end of treatment under your plan. What challenges do you anticipate getting there?"],
    })).toEqual({ question: phase.exampleQuestions[0], targetCriterionId: "sm1-6.1" });
  });
  it("allows discussion of mechanics once the learner has addressed the end point", () => {
    expect(enforceEndPositionFirst({ ...input, progress: { ...progress, criteriaMet: ["sm1-6.1"] } })).toBeNull();
  });
  it("does not apply to other case guidance, unrelated answers, or an already suitable question", () => {
    expect(enforceEndPositionFirst({ ...input, phase: { ...phase, tutorGuidance: [] } })).toBeNull();
    expect(enforceEndPositionFirst({ ...input, answer: "I'd reassess both molars", proposedQuestion: "When would you review them?" })).toBeNull();
    expect(enforceEndPositionFirst({ ...input, proposedQuestion: "Where will the molars end up after treatment?" })).toBeNull();
  });
  it("does not repeat an authored question or invent a new answer", () => {
    expect(enforceEndPositionFirst({ ...input, askedQuestions: [phase.exampleQuestions[0]] })).toBeNull();
  });
});
