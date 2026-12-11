import { describe, expect, it } from "vitest";
import type { LearnerState } from "@/lib/domain";
import { buildSessionSummary } from "@/lib/tutor/summary";

const learnerState = (overrides: Partial<LearnerState> = {}): LearnerState => ({
  sessionId: "00000000-0000-4000-8000-000000000001",
  currentGoal: "Reason from the supplied evidence.",
  previousErrors: [],
  strengths: [],
  weaknesses: [],
  nextStrategy: "reflect",
  phaseAttempts: {},
  mastery: {},
  version: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

describe("buildSessionSummary", () => {
  it("uses case-agnostic completion wording for a one-phase session", () => {
    const summary = buildSessionSummary([], learnerState({
      phaseProgress: {
        "1": {
          criteriaMet: [],
          bestClassification: "partial",
          noProgressCount: 0,
          supportLevel: 2,
          awaitingApplication: false,
          completedWithSupport: true,
          completed: true,
        },
      },
    }), true);

    expect(summary.narrative).toContain("You finished all the phases and the reflection.");
    expect(summary.narrative).not.toContain("identification, assessment, risk, management");
    expect(summary.narrative).toContain("Phase 1 was completed with help from the tutor.");
  });

  it("keeps the formative caveat when a session ends before completion", () => {
    const summary = buildSessionSummary([], learnerState(), false);

    expect(summary.narrative).toContain("You ended the session before finishing all the phases.");
  });

  it("does not claim supported completion after Help reveal but before application", () => {
    const summary = buildSessionSummary([], learnerState({
      phaseProgress: {
        "1": {
          criteriaMet: [], bestClassification: "vague", noProgressCount: 0,
          supportLevel: 2, awaitingApplication: true,
          completedWithSupport: true, completed: false,
        },
      },
    }), false);
    expect(summary.supportedPhases).toEqual([]);
    expect(summary.narrative).toContain("You ended the session before finishing all the phases.");
    expect(summary.narrative).not.toContain("was completed with help from the tutor");
  });

  it("deduplicates near-identical reasoning gaps before the display cap", () => {
    const summary = buildSessionSummary([], learnerState({
      weaknesses: [
        "Phase 1: Needs to explain the adjacent root risk",
        "Phase 1: Should explain risk to the adjacent root",
        "Phase 2: Needs to justify the monitoring checkpoint",
        "Phase 3: Needs to name the fallback plan",
        "Phase 4: Needs to explain the patient concern",
      ],
    }), false);

    expect(summary.weaknesses).toEqual([
      "Phase 1: Should explain risk to the adjacent root",
      "Phase 2: Needs to justify the monitoring checkpoint",
      "Phase 3: Needs to name the fallback plan",
      "Phase 4: Needs to explain the patient concern",
    ]);
  });
});
