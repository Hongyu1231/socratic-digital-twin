import { describe, expect, it } from "vitest";

import type { CasePhase, PhaseTutorProgress, TutorEvaluationResult } from "@/lib/domain";
import { normalizeCriterionTags, phaseCriteria } from "@/lib/tutor/criteria";
import { avoidRepeatedQuestion, progressPhase, requestHelpProgress, SUPPORT_FALLBACK_QUESTION, SupportFallbackUnavailableError, supportQuestion, supportTarget } from "@/lib/tutor/progression";

const phase = (overrides: Partial<CasePhase> = {}): CasePhase => ({
  id: "phase-1",
  caseId: "case-1",
  order: 1,
  title: "Observe",
  goal: "Describe the supplied evidence before deciding.",
  rubric: [
    { id: "observation", text: "States a specific observation", revealText: "State the visible observation." },
    { id: "evidence", text: "Names the supporting evidence", revealText: "Name the supporting record." },
  ],
  starterQuestion: "What do you notice?",
  exampleQuestions: ["Which record supports that observation?"],
  ...overrides,
});

const evaluation = (overrides: Partial<TutorEvaluationResult> = {}): TutorEvaluationResult => ({
  classification: "partial",
  confidence: 0.8,
  reasoningGap: "The answer is incomplete.",
  misconceptionKey: null,
  strategy: "probe",
  feedback: "What evidence supports that?",
  nextQuestion: "What evidence supports that?",
  memoryPatch: { addErrors: [], addStrengths: [], addWeaknesses: [], masteryDelta: 0 },
  source: "deterministic",
  ...overrides,
});

const progress = (overrides: Partial<PhaseTutorProgress> = {}): PhaseTutorProgress => ({
  criteriaMet: [],
  bestClassification: "wrong",
  noProgressCount: 0,
  supportLevel: 0,
  awaitingApplication: false,
  completedWithSupport: false,
  completed: false,
  ...overrides,
});

describe("phase criteria normalization", () => {
  it("preserves explicit criterion IDs and gives legacy strings stable compatibility IDs", () => {
    expect(phaseCriteria(phase())).toEqual([
      { id: "observation", text: "States a specific observation", revealText: "State the visible observation." },
      { id: "evidence", text: "Names the supporting evidence", revealText: "Name the supporting record." },
    ]);
    expect(phaseCriteria(phase({ rubric: ["first observation", "supporting evidence"] }))).toEqual([
      { id: "r1", text: "first observation" },
      { id: "r2", text: "supporting evidence" },
    ]);
  });

  it("sanitizes unknown tags without discarding independently valid tags", () => {
    const result = normalizeCriterionTags(evaluation({
      targetCriterionId: "observation",
      criteriaMet: ["observation", "unknown", "observation"],
      acknowledgement: "That is a useful observation.",
    }), phase());

    expect(result.targetCriterionId).toBe("observation");
    expect(result.criteriaMet).toEqual(["observation"]);
    expect(result.acknowledgement).toBe("That is a useful observation.");

    const invalidTarget = normalizeCriterionTags(evaluation({
      targetCriterionId: "not-a-criterion",
      criteriaMet: ["evidence"],
      acknowledgement: "Evidence is still needed.",
    }), phase());
    expect(invalidTarget.targetCriterionId).toBeNull();
    expect(invalidTarget.criteriaMet).toEqual(["evidence"]);
    expect(invalidTarget.acknowledgement).toBe("Evidence is still needed.");
  });

  it("removes an invalid acknowledgement independently of valid criterion tags", () => {
    const result = normalizeCriterionTags(evaluation({
      targetCriterionId: "evidence",
      criteriaMet: ["observation", "evidence"],
      acknowledgement: "Can you explain why?",
    }), phase());

    expect(result.acknowledgement).toBeUndefined();
    expect(result.targetCriterionId).toBe("evidence");
    expect(result.criteriaMet).toEqual(["observation", "evidence"]);
  });

  it("does not infer explicit criteria from a correct classification, while retaining legacy compatibility", () => {
    const explicit = normalizeCriterionTags(evaluation({ classification: "correct", criteriaMet: undefined }), phase());
    expect(explicit.criteriaMet).toEqual([]);

    const legacy = normalizeCriterionTags(
      evaluation({ classification: "correct", criteriaMet: undefined }),
      phase({ rubric: ["first observation", "supporting evidence"] }),
    );
    expect(legacy.criteriaMet).toEqual(["r1", "r2"]);
  });
});

describe("phase progression", () => {
  it("keeps criterion evidence independent from the quality classification", () => {
    const result = progressPhase(
      phase(),
      undefined,
      evaluation({ classification: "wrong", criteriaMet: [
        { id: "observation", evidence: "The answer identifies the visible finding." },
        { id: "evidence", evidence: "The answer names the supporting record." },
      ] }),
      1,
      false,
    );

    expect(result.state.criteriaMet).toEqual(["observation", "evidence"]);
    expect(result.complete).toBe(true);
  });

  it("requires all criteria across the union of correct answers before advancing", () => {
    const first = progressPhase(
      phase(),
      undefined,
      evaluation({ classification: "correct", criteriaMet: ["observation"] }),
      1,
      false,
    );
    expect(first.state.criteriaMet).toEqual(["observation"]);
    expect(first.complete).toBe(false);

    const second = progressPhase(
      phase(),
      first.state,
      evaluation({ classification: "correct", criteriaMet: ["evidence"] }),
      2,
      false,
    );
    expect(second.state.criteriaMet).toEqual(["observation", "evidence"]);
    expect(second.complete).toBe(true);
  });

  it("advances on accumulated criteria without a correct-classification gate", () => {
    const first = progressPhase(
      phase(),
      undefined,
      evaluation({ classification: "partial", criteriaMet: [{ id: "observation", evidence: "The record shows an unerupted canine." }] }),
      1,
      false,
    );
    expect(first.complete).toBe(false);

    const second = progressPhase(
      phase(),
      first.state,
      evaluation({ classification: "vague", criteriaMet: [{ id: "evidence", evidence: "The supporting record is the panoramic image." }] }),
      2,
      false,
    );
    expect(second.complete).toBe(true);
    expect(second.state.criteriaMet).toEqual(["observation", "evidence"]);
  });

  it("resets only on genuine progress, so vague/partial oscillation eventually escalates", () => {
    const vague = progressPhase(phase(), undefined, evaluation({ classification: "vague", criteriaMet: [] }), 1, false);
    expect(vague.state.noProgressCount).toBe(0);

    const partial = progressPhase(phase(), vague.state, evaluation({ classification: "partial", criteriaMet: [] }), 2, false);
    expect(partial.state.noProgressCount).toBe(0);

    const vagueAgain = progressPhase(phase(), partial.state, evaluation({ classification: "vague", criteriaMet: [] }), 3, false);
    expect(vagueAgain.state.noProgressCount).toBe(1);
    const partialAgain = progressPhase(phase(), vagueAgain.state, evaluation({ classification: "partial", criteriaMet: [] }), 4, false);
    expect(partialAgain.state.noProgressCount).toBe(0);
    expect(partialAgain.state.supportLevel).toBe(1);
    expect(partialAgain.escalated).toBe(true);
  });

  it("escalates after two no-progress turns at each support level", () => {
    const first = progressPhase(phase(), undefined, evaluation({ classification: "wrong" }), 1, false);
    expect(first.state.supportLevel).toBe(0);
    const levelOne = progressPhase(phase(), first.state, evaluation({ classification: "wrong" }), 2, false);
    expect(levelOne.state.supportLevel).toBe(1);
    expect(levelOne.state.noProgressCount).toBe(0);

    const third = progressPhase(phase(), levelOne.state, evaluation({ classification: "wrong" }), 3, false);
    expect(third.state.supportLevel).toBe(1);
    const levelTwo = progressPhase(phase(), third.state, evaluation({ classification: "wrong" }), 4, false);
    expect(levelTwo.state.supportLevel).toBe(2);
    expect(levelTwo.state.awaitingApplication).toBe(true);
    expect(levelTwo.state.noProgressCount).toBe(0);
  });

  it("forces the reveal ceiling even when a scripted move blocks advancement", () => {
    const result = progressPhase(
      phase({ phaseCeiling: 3 }),
      undefined,
      evaluation({ classification: "correct", criteriaMet: ["observation", "evidence"] }),
      3,
      true,
    );

    expect(result.complete).toBe(false);
    expect(result.state.supportLevel).toBe(2);
    expect(result.state.awaitingApplication).toBe(true);
  });

  it("keeps a reveal pending for application, then completes with support regardless of the application grade", () => {
    const reveal = progressPhase(
      phase(),
      progress({ supportLevel: 2 }),
      evaluation({ classification: "partial", criteriaMet: [] }),
      2,
      false,
    );
    expect(reveal.complete).toBe(false);
    expect(reveal.state.awaitingApplication).toBe(true);
    expect(reveal.state.completedWithSupport).toBe(false);

    const application = progressPhase(
      phase(),
      reveal.state,
      evaluation({ classification: "wrong", criteriaMet: [] }),
      3,
      false,
    );
    expect(application.complete).toBe(true);
    expect(application.state.completed).toBe(true);
    expect(application.state.completedWithSupport).toBe(true);
    expect(application.state.awaitingApplication).toBe(false);
  });

  it("does not mark an ordinary correct answer as support-completed", () => {
    const result = progressPhase(
      phase(),
      undefined,
      evaluation({ classification: "correct", criteriaMet: ["observation", "evidence"] }),
      1,
      false,
    );

    expect(result.complete).toBe(true);
    expect(result.state.completedWithSupport).toBe(false);
  });

  it("keeps explicit level-one Help attribution when the same phase later completes", () => {
    const help = requestHelpProgress(undefined);
    expect(help.eligible).toBe(true);
    expect(help.state.supportLevel).toBe(1);
    expect(help.state.completedWithSupport).toBe(false);

    const result = progressPhase(
      phase(),
      help.state,
      evaluation({ classification: "partial", criteriaMet: ["observation", "evidence"] }),
      1,
      false,
    );

    expect(result.complete).toBe(true);
    expect(result.state.completed).toBe(true);
    expect(result.state.completedWithSupport).toBe(true);
  });
});

describe("accepted extras never gate or prolong required reasoning", () => {
  const withExtras = () => phase({ acceptedExtras: [{ id: "bonus-parallax", text: "Mentions parallax" }] });

  it.each([null, undefined, "unknown", "bonus-parallax"])("does not reset support or update best-label for answer tag %s", (answerCriterionId) => {
    const result = progressPhase(withExtras(), progress({ bestClassification: "partial", noProgressCount: 1 }),
      evaluation({ classification: "correct", answerCriterionId, criteriaMet: [] }), 2, false);
    expect(result.state.bestClassification).toBe("partial");
    expect(result.state.supportLevel).toBe(1);
    expect(result.escalated).toBe(true);
    expect(result.complete).toBe(false);
  });

  it("sanitizes extra IDs independently of quality and next-question IDs", () => {
    const result = normalizeCriterionTags(evaluation({ classification: "correct", answerCriterionId: "bonus-parallax", targetCriterionId: "bonus-parallax", criteriaMet: ["bonus-parallax"] }), withExtras());
    expect(result).toMatchObject({ classification: "correct", answerCriterionId: null, targetCriterionId: null, criteriaMet: [] });
  });

  it("allows quality improvement on a required answer even when the next question targets another criterion", () => {
    const result = progressPhase(withExtras(), progress({ bestClassification: "vague", noProgressCount: 1 }),
      evaluation({ classification: "partial", answerCriterionId: "observation", targetCriterionId: "evidence", criteriaMet: [] }), 2, false);
    expect(result.state.bestClassification).toBe("partial");
    expect(result.state.noProgressCount).toBe(0);
    expect(result.state.supportLevel).toBe(0);
  });

  it("new required evidence remains progress without a valid answer tag; missing extras do not block completion", () => {
    const result = progressPhase(withExtras(), progress({ criteriaMet: ["observation"], noProgressCount: 1 }),
      evaluation({ classification: "partial", answerCriterionId: null, criteriaMet: [{ id: "evidence", evidence: "The occlusal record supports localisation." }] }), 2, false);
    expect(result.complete).toBe(true);
    expect(result.state.criteriaMet).toEqual(["observation", "evidence"]);
    expect(result.state.noProgressCount).toBe(0);
  });

  it("does not infer all legacy criteria from an untagged bonus answer", () => {
    const legacy = phase({ rubric: ["Required observation"], acceptedExtras: [{ id: "bonus", text: "Optional" }] });
    expect(normalizeCriterionTags(evaluation({ classification: "correct" }), legacy).criteriaMet).toEqual([]);
  });
});

describe("support and repeated-question safeguards", () => {
  it("asks for the first unmet criterion at reveal level", () => {
    const question = supportQuestion(phase(), progress({ supportLevel: 2, criteriaMet: ["observation"] }));
    expect(question).toBe("Name the supporting record. How would you use this in your plan?");
    expect(supportTarget(phase(), progress({ supportLevel: 2, criteriaMet: ["observation"] }))?.id).toBe("evidence");
  });

  it("uses fixed plain fallbacks that never carry the phase goal or an internal label", () => {
    const empty = phase({ rubric: [] });
    const fallbacks = [
      supportQuestion(phase(), progress({ supportLevel: 1 })),
      supportQuestion(phase(), progress({ supportLevel: 2 })),
      supportQuestion(empty, progress({ supportLevel: 1 })),
      supportQuestion(empty, progress({ supportLevel: 2 })),
      avoidRepeatedQuestion("What do you notice?", ["What do you notice?", "Which record supports that observation?"], phase(), 3),
    ];
    expect(fallbacks[0]).toBe("Have another look at the supplied records. Which record supports that observation?");
    expect(fallbacks[2]).toBe(SUPPORT_FALLBACK_QUESTION);
    expect(fallbacks[3]).toBe(SUPPORT_FALLBACK_QUESTION);
    for (const text of fallbacks) {
      expect(text).not.toContain("Suppose a colleague");
      expect(text).not.toMatch(/^Review point:/);
      expect(text).not.toContain("Describe the supplied evidence before deciding");
      expect(text).not.toContain("\u2014");
    }
  });

  it("falls back to legacy string rubric text for a review point", () => {
    const legacyPhase = phase({ rubric: ["Name the visible observation", "Link it to the supplied record"] });
    const question = supportQuestion(legacyPhase, progress({ supportLevel: 2, criteriaMet: ["r1"] }));

    expect(question).toBe("Link it to the supplied record. How would you use this in your plan?");
  });

  it("uses an unused example or a deterministic fallback for an exact duplicate", () => {
    const current = "Which finding matters most?";
    const next = avoidRepeatedQuestion(current, [current], phase({ exampleQuestions: ["Which record supports that observation?"] }), 4);
    expect(next).toBe("Which record supports that observation?");

    const fallback = avoidRepeatedQuestion(
      current,
      [current, "Which record supports that observation?"],
      phase({ exampleQuestions: ["Which record supports that observation?"] }),
      4,
    );
    expect(fallback).not.toBe(current);
    expect(fallback).not.toBe("Which record supports that observation?");
    expect(fallback.match(/\?/g)).toHaveLength(1);
  });

  it("asks what is still unsure before the attempt-numbered last resort", () => {
    const current = "Which finding matters most?";
    const genericBackups = ["Which remaining point would you explore next?", "What would help you resolve the remaining uncertainty?", "In Observe, which finding would you check next?"];
    const exhausted = [current, "Which record supports that observation?", ...genericBackups];
    const examples = phase({ exampleQuestions: ["Which record supports that observation?"] });

    expect(avoidRepeatedQuestion(current, exhausted, examples, 4)).toBe("Which part of this are you still unsure about?");
    expect(avoidRepeatedQuestion(current, [...exhausted, "Which part of this are you still unsure about?"], examples, 4))
      .toBe("For this attempt (4), what else would help you explain your decision?");
  });

  it("keeps fallback turns bounded and never repeats an earlier application question", () => {
    const first = supportQuestion(phase(), progress({ supportLevel: 1 }));
    expect(first.split(/\s+/).length).toBeLessThanOrEqual(40);
    expect(first.match(/\?/g)).toHaveLength(1);
    const next = supportQuestion(phase(), progress({ supportLevel: 2 }), ["Earlier finding. How would you use this in your plan?"]);
    expect(next).toBe("State the visible observation. What would this change in your plan?");
    expect(next.split(/\s+/).length).toBeLessThanOrEqual(60);
  });

  it("does not truncate a clinical reveal to meet the fallback word budget", () => {
    const tooLong = phase({ rubric: [{ id: "long", text: "A short rubric", revealText: `${"clinically relevant ".repeat(35)}but this finding is uncertain.` }] });
    expect(() => supportQuestion(tooLong, progress({ supportLevel: 2 }))).toThrow(SupportFallbackUnavailableError);
  });
});
