import { beforeAll, beforeEach, describe, expect, it, afterEach } from "vitest";

import type { CasePhase, ClinicalCase, SessionBundle } from "@/lib/domain";
import { DEMO_ADMIN_ID, DEMO_STUDENT_ID } from "@/lib/seed";
import { InMemoryTutorRepository } from "@/lib/repository/memory";
import { resetRepositoryForTests } from "@/lib/repository";
import { getTutorEngine, getTutorMode } from "@/lib/tutor";
import { OpenAITutor } from "@/lib/tutor/openai";
import { submitStudentAnswer, submitTutorHelp } from "@/lib/tutor/state-machine";

const runLive = process.env.RUN_TUTOR_RECOVERY_LIVE_TESTS === "true";
const liveDescribe = runLive ? describe : describe.skip;
const ANSWER_TIMEOUT_MS = 75_000;
const RECOVERY_TIMEOUT_MS = 150_000;

const AUTHORED_END_POSITION_QUESTION = "Where will the molar end up at the end of treatment?";
const PHASE6_CRITERIA = [
  "recovery-end-position",
  "recovery-monitoring",
  "recovery-uncertainty",
  "recovery-patient-priority",
] as const;

let repository: InMemoryTutorRepository;
let previousMaterialsDir: string | undefined;

function phase(overrides: Partial<CasePhase> = {}): CasePhase {
  return {
    id: "",
    caseId: "",
    order: 1,
    title: "Synthetic clinical reasoning",
    goal: "Use the supplied record to make and check a defensible clinical decision.",
    rubric: [
      {
        id: "recovery-record-finding",
        text: "Identify the supplied record finding before making an irreversible treatment decision.",
        revealText: "The supplied record requires a review before an irreversible treatment decision.",
      },
      {
        id: "recovery-decision-sequence",
        text: "Put the review checkpoint before the irreversible treatment decision.",
        revealText: "Review the record before making the irreversible treatment decision.",
      },
    ],
    starterQuestion: "What does the supplied record require before an irreversible treatment decision?",
    exampleQuestions: ["Which part of the record would you check before deciding?"],
    phaseCeiling: 8,
    noProgressLimit: 8,
    ...overrides,
  };
}

function makeCase(phases: CasePhase[], patch: Partial<ClinicalCase> = {}): ClinicalCase {
  return {
    id: "",
    title: "Synthetic tutor recovery case",
    description: "A synthetic case used only by the opt-in live tutor recovery regression.",
    difficulty: "foundation",
    status: "draft",
    learningObjectives: ["Reason from a supplied clinical record", "Check a decision before acting"],
    phases,
    attachments: [],
    findings: [],
    ...patch,
  };
}

function correctionCase() {
  return makeCase([
    phase({
      title: "Challenge an unsupported plan",
      goal: "Use the supplied record to challenge an unsupported irreversible plan.",
      rubric: [
        {
          id: "recovery-review-required",
          text: "Identify that the supplied record requires a review checkpoint before irreversible treatment.",
          revealText: "The supplied record requires a review checkpoint before irreversible treatment.",
        },
        {
          id: "recovery-sequence-required",
          text: "Keep the review checkpoint before the irreversible treatment decision.",
          revealText: "Keep the review checkpoint before the irreversible treatment decision.",
        },
      ],
      starterQuestion: "What does the supplied record require before an irreversible treatment decision?",
      exampleQuestions: ["Which part of the record should you check before deciding?"],
    }),
  ], {
    title: "Synthetic correction recovery",
    description: "The supplied record explicitly requires a review checkpoint before any irreversible treatment.",
    correctionProbes: 1,
    findings: [{
      id: "review-record",
      title: "Supplied record",
      text: "A review checkpoint is required before any irreversible treatment.",
      unlockPhase: 1,
    }],
  });
}

function phase6Case() {
  const phase6: CasePhase = phase({
    title: "Phase 6 — review and commit",
    goal: "Work backwards from the final position, set a monitoring checkpoint, and include uncertainty and patient priorities.",
    rubric: [
      {
        id: "recovery-end-position",
        text: "Describes the end point and works backwards from it: states where the molar should end up before discussing mechanics.",
        revealText: "State the molar's intended final position before discussing mechanics.",
      },
      {
        id: "recovery-monitoring",
        text: "States a reassessment checkpoint and a fallback if the expected movement does not happen.",
        revealText: "Set a review checkpoint and a fallback if the expected movement does not occur.",
      },
      {
        id: "recovery-uncertainty",
        text: "Names the main uncertainty in the supplied record.",
        revealText: "Name the main uncertainty in the supplied record.",
      },
      {
        id: "recovery-patient-priority",
        text: "Includes the patient's priorities in the final decision.",
        revealText: "Include the patient's priorities in the final decision.",
      },
    ],
    starterQuestion: "Picture the end of treatment. What would you monitor before committing to the plan?",
    exampleQuestions: [
      AUTHORED_END_POSITION_QUESTION,
      "What review checkpoint would change your next step?",
      "Which uncertainty matters most to the patient?",
    ],
    tutorGuidance: ["Ask the learner to describe the final tooth positions before discussing mechanics."],
    tutorMoves: [{
      id: "missing-monitoring-checkpoint",
      strategy: "probe",
      question: "What review would you plan before making a decision?",
      answerIncludesAny: ["no monitoring"],
      recordError: "Skipped the monitoring checkpoint.",
      blockAdvancement: true,
      targetCriterionId: "recovery-monitoring",
    }],
  });
  return makeCase([phase6], {
    title: "Synthetic phase-six recovery",
    description: "The supplied record shows a tilted lower second molar whose position must be reviewed before irreversible treatment.",
    findings: [{
      id: "molar-record",
      title: "Supplied record",
      text: "The lower second molar is tilted, and its position must be reviewed before irreversible treatment. The patient prioritises retaining the natural molar and avoiding repeated surgery.",
      unlockPhase: 1,
    }],
  });
}

async function startSession(clinicalCase: ClinicalCase): Promise<SessionBundle> {
  const saved = await repository.saveCase(clinicalCase, DEMO_ADMIN_ID);
  await repository.publishCase(saved.id);
  return repository.createSession(DEMO_STUDENT_ID, saved.id);
}

function assertOpenAiEvaluation(bundle: SessionBundle) {
  const evaluation = bundle.session.evaluations.at(-1);
  expect(evaluation?.provider).toBe("openai");
  expect(evaluation?.fallbackFrom).toBeUndefined();
  return evaluation!;
}

function assertOpenAiHelp(bundle: SessionBundle, level: 1 | 2) {
  const message = bundle.session.messages.at(-1);
  expect(message).toMatchObject({
    sender: "ai",
    turnKind: "help",
    helpRequested: true,
    supportLevel: level,
    supportProvider: "openai",
  });
  expect(message?.content.trim().length).toBeGreaterThan(0);
  expect((message?.content.match(/[?？]/g) ?? []).length).toBe(1);
  return message!;
}

liveDescribe("opt-in live tutor recovery regressions", () => {
  beforeAll(() => {
    if (process.env.TUTOR_PROVIDER?.trim().toLowerCase() !== "openai") {
      throw new Error("Set TUTOR_PROVIDER=openai for the live tutor recovery regression.");
    }
    if (!process.env.OPENAI_API_KEY || !process.env.OPENAI_MODEL) {
      throw new Error("OPENAI_API_KEY and OPENAI_MODEL are required for the live tutor recovery regression.");
    }
    // The state machine obtains this same concrete engine through getTutorEngine.
    // Keep this assertion explicit so a deterministic fallback cannot silently
    // make the regression pass.
    expect(getTutorMode()).toBe("openai");
    expect(getTutorEngine()).toBeInstanceOf(OpenAITutor);
  });

  beforeEach(() => {
    // The fixture is self-contained. Do not accidentally make it depend on a
    // developer's private teaching pack when the live command loads .env.local.
    previousMaterialsDir = process.env.TUTOR_MATERIALS_DIR;
    delete process.env.TUTOR_MATERIALS_DIR;
    repository = new InMemoryTutorRepository();
    repository.reset();
    resetRepositoryForTests(repository);
  });

  afterEach(() => {
    resetRepositoryForTests();
    if (previousMaterialsDir === undefined) delete process.env.TUTOR_MATERIALS_DIR;
    else process.env.TUTOR_MATERIALS_DIR = previousMaterialsDir;
  });

  it("uses real wrong-answer confidence to apply the correction policy without echoing the wrong plan", async () => {
    let bundle = await startSession(correctionCase());
    const wrongPlan = "The record proves no review is needed; I would extract immediately and decide the final position later.";

    bundle = await submitStudentAnswer(bundle.session.id, DEMO_STUDENT_ID, wrongPlan, "recovery-correction-1");
    const first = assertOpenAiEvaluation(bundle);
    expect(first.classification).toBe("wrong");

    bundle = await submitStudentAnswer(bundle.session.id, DEMO_STUDENT_ID, wrongPlan, "recovery-correction-2");
    const second = assertOpenAiEvaluation(bundle);
    expect(second.classification).toBe("wrong");

    const message = bundle.session.messages.at(-1)!;
    if (first.confidence >= 0.85 && second.confidence >= 0.85) {
      expect(message.moveType).toBe("correction");
      expect(message.content).toMatch(/^That statement is incorrect\./);
      expect(message.content.toLowerCase()).not.toContain("extract immediately");
      expect(message.content.toLowerCase()).not.toContain("no review is needed");
    } else {
      expect(message.content).not.toMatch(/^That statement is incorrect\./);
    }
    expect(message.supportProvider).toBeUndefined();
    expect(bundle.session.messages.filter((item) => item.turnKind === "help")).toHaveLength(0);
  }, ANSWER_TIMEOUT_MS);

  it("credits monitoring before the other phase-six criteria, keeps Help ungraded, and clears stale gaps only after supported completion", async () => {
    let bundle = await startSession(phase6Case());

    bundle = await submitStudentAnswer(
      bundle.session.id,
      DEMO_STUDENT_ID,
      "No monitoring is needed; I would use uprighting springs immediately.",
      "recovery-phase6-wrong",
    );
    assertOpenAiEvaluation(bundle);
    expect(bundle.session.state.reflectionAsked).toBe(false);
    expect(bundle.session.state.phaseEvidence?.["1"]?.previousErrors).toContain("Skipped the monitoring checkpoint.");
    expect(bundle.session.messages.at(-1)?.content).toContain(AUTHORED_END_POSITION_QUESTION);

    bundle = await submitStudentAnswer(
      bundle.session.id,
      DEMO_STUDENT_ID,
      "I would review the molar at six months and use a fallback plan if the expected movement does not occur.",
      "recovery-phase6-monitoring",
    );
    assertOpenAiEvaluation(bundle);
    const afterMonitoring = bundle.session.state.phaseProgress?.["1"];
    expect(afterMonitoring?.criteriaMet).toContain("recovery-monitoring");
    expect(afterMonitoring?.criteriaMet).not.toEqual(expect.arrayContaining([...PHASE6_CRITERIA].filter((id) => id !== "recovery-monitoring")));
    expect(bundle.session.state.reflectionAsked).toBe(false);

    const attemptsBeforeHelp = bundle.session.state.phaseAttempts["1"];
    const evaluationsBeforeHelp = bundle.session.evaluations.length;
    bundle = await submitTutorHelp(bundle.session.id, DEMO_STUDENT_ID, "recovery-phase6-help-1");
    assertOpenAiHelp(bundle, 1);
    expect(bundle.session.evaluations).toHaveLength(evaluationsBeforeHelp);
    expect(bundle.session.state.phaseAttempts["1"]).toBe(attemptsBeforeHelp);
    expect(bundle.session.state.phaseProgress?.["1"]?.criteriaMet).toEqual(afterMonitoring?.criteriaMet);
    expect(bundle.session.state.reflectionAsked).toBe(false);

    bundle = await submitTutorHelp(bundle.session.id, DEMO_STUDENT_ID, "recovery-phase6-help-2");
    assertOpenAiHelp(bundle, 2);
    expect(bundle.session.evaluations).toHaveLength(evaluationsBeforeHelp);
    expect(bundle.session.state.phaseProgress?.["1"]).toMatchObject({
      supportLevel: 2,
      awaitingApplication: true,
      completedWithSupport: true,
    });
    expect(bundle.session.state.reflectionAsked).toBe(false);

    bundle = await submitStudentAnswer(
      bundle.session.id,
      DEMO_STUDENT_ID,
      "The supplied record shows a tilted lower second molar. My goal is to have it upright within the arch with its crown in functional occlusion. Working backwards from that position, I would first ensure sufficient space for uprighting and then select a controlled movement towards that destination, rather than picking a spring before deciding the final position. I would review it at six months and use a fallback plan if the expected movement does not occur. The main uncertainty is whether it will move as expected. Because the patient wants to retain the natural molar and avoid repeated surgery, I would discuss the chance of uprighting versus an irreversible alternative and agree a review checkpoint before making that shared decision.",
      "recovery-phase6-application",
    );
    const finalAnswer = assertOpenAiEvaluation(bundle);
    expect(finalAnswer.completedWithSupport).toBe(true);
    expect(finalAnswer.criteriaMet).toEqual(expect.arrayContaining([expect.objectContaining({ id: "recovery-end-position" })]));
    const progress = bundle.session.state.phaseProgress?.["1"];
    expect(progress?.criteriaMet).toEqual(expect.arrayContaining([...PHASE6_CRITERIA]));
    expect(new Set(progress?.criteriaMet)).toEqual(new Set(PHASE6_CRITERIA));
    expect(progress).toMatchObject({ completed: true, completedWithSupport: true });
    expect(bundle.session.state.reflectionAsked).toBe(true);
    expect(bundle.session.messages.at(-1)?.moveType).toBe("reflection");
    expect(bundle.session.state.phaseEvidence?.["1"]).toMatchObject({
      completed: true,
      weaknesses: [],
      previousErrors: [],
    });
    expect(bundle.session.state.weaknesses).not.toContain("Phase 1: Skipped the monitoring checkpoint.");
    expect(bundle.session.state.previousErrors).not.toContain("Phase 1: Skipped the monitoring checkpoint.");

    bundle = await submitStudentAnswer(
      bundle.session.id,
      DEMO_STUDENT_ID,
      "I would revisit the monitoring checkpoint and the patient's priorities if the plan changed.",
      "recovery-phase6-reflection",
    );
    expect(bundle.session.status).toBe("completed");
    expect(bundle.session.evaluations.at(-1)?.isReflection).toBe(true);
    expect(bundle.session.summary?.weaknesses).not.toContain("Phase 1: Skipped the monitoring checkpoint.");
    expect(bundle.session.summary?.completedAllPhases).toBe(true);
  }, RECOVERY_TIMEOUT_MS);
});
