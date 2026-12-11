import { describe, expect, it } from "vitest";
import type { CasePhase, PhaseTutorProgress } from "@/lib/domain";
import molarContent from "@/content/second-molars/case-1.json";
import { groundFollowUpQuestion, hasOffTargetMechanics, hasUnsupportedTiming, targetedAuthoredQuestion } from "@/lib/tutor/question-grounding";

const phase = { ...molarContent.phases[1], id: "p2", caseId: "test", order: 2 } as CasePhase;
const progress: PhaseTutorProgress = {
  criteriaMet: ["sm1-2.1", "sm1-2.2", "sm1-2.3", "sm1-2.4"],
  bestClassification: "partial", noProgressCount: 0, supportLevel: 0,
  awaitingApplication: false, completedWithSupport: false, completed: false,
};

describe("grounded current-phase questions", () => {
  it("replaces an invented review interval with a source question about the missing space point", () => {
    expect(groundFollowUpQuestion({ phase, progress, question: "Would you bond #47 now and review #37 in 3 months?",
      targetCriterionId: "sm1-2.5", askedQuestions: [] })).toEqual({
      question: "Is there space available behind each second molar?", targetCriterionId: "sm1-2.5",
    });
  });
  it("does not return to a point already credited on this answer", () => {
    const result = groundFollowUpQuestion({ phase, progress,
      question: "How would you describe the roots?", targetCriterionId: "sm1-2.3", askedQuestions: [] });
    expect(result?.targetCriterionId).toBe("sm1-2.5");
    expect(result?.question).toContain("space");
  });
  it("rejects mechanics drift even when the model tags a valid missing criterion", () => {
    expect(groundFollowUpQuestion({ phase, progress, question: "Which molar would you bond first?",
      targetCriterionId: "sm1-2.5", askedQuestions: [] })?.question).toContain("space");
    expect(hasOffTargetMechanics("What would you check before bonding?", { id: "exposure", text: "Assesses exposed crown surface for bonding" })).toBe(false);
    expect(hasOffTargetMechanics("Which molar would you bond first?", { id: "exposure", text: "Assesses exposed crown surface for bonding" })).toBe(true);
  });
  it("preserves a grounded question and grade-independent evidence", () => {
    expect(groundFollowUpQuestion({ phase, progress, question: "What lies behind the second molars?",
      targetCriterionId: "sm1-2.5", askedQuestions: [] })).toBeNull();
    expect(progress.criteriaMet).toHaveLength(4);
  });
  it("rejects demands for exact months even when the source includes the patient's age in years", () => {
    expect(hasUnsupportedTiming("What exact timetable in months would you set?", "She is 13 years old; review after a few months.")).toBe(true);
    expect(hasUnsupportedTiming("How many months would you wait?", "A progress checkpoint is needed.")).toBe(true);
    expect(hasUnsupportedTiming("When would you review progress?", "Review after a few months.")).toBe(false);
  });
  it("preserves source-backed intervals and rejects an unsupported one", () => {
    expect(hasUnsupportedTiming("What would you assess after 6 months?", "Review after 6 months.")).toBe(false);
    expect(hasUnsupportedTiming("What would you assess after 3 months?", "Review after a few months.")).toBe(true);
  });
  it("never reuses an authored question already asked", () => {
    const point = phase.rubric[4];
    if (typeof point === "string") throw new Error("Expected a structured point");
    const asked = phase.exampleQuestions;
    expect(targetedAuthoredQuestion(phase, point, asked)).toBeUndefined();
  });
});
