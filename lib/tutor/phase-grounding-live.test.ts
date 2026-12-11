import { describe, expect, it, vi } from "vitest";
import type { CasePhase, LearnerState, TutorEvaluateInput } from "@/lib/domain";
import content from "@/content/second-molars/case-1.json";
import { OpenAITutor } from "@/lib/tutor/openai";
import { generateTutorSupport } from "@/lib/tutor/support";
import { criterionIds, phaseCriteria } from "@/lib/tutor/criteria";
import { hasUnsupportedTiming, phaseQuestionSource } from "@/lib/tutor/question-grounding";

const live = process.env.RUN_PHASE_GROUNDING_LIVE_TESTS === "true" ? describe : describe.skip;
const models = (process.env.TUTOR_GROUNDING_COMPARE_MODELS ?? "gpt-5-mini").split(",");
const phase = (index: number) => ({ ...content.phases[index], id: `grounding-${index}`, caseId: "grounding", order: index + 1 }) as CasePhase;
const state = (order: number): LearnerState => ({
  sessionId: "grounding-live", currentGoal: phase(order - 1).goal, previousErrors: [], strengths: [], weaknesses: [],
  nextStrategy: "probe", phaseAttempts: { [order]: 0 }, mastery: {}, version: 1, updatedAt: new Date().toISOString(),
});
const answers = [
  "She's 13 and 1.5 years past menarche, concerned about her front teeth and a lower tooth growing inside. That lower tooth is #43 erupted lingually. Both #37 and #47 are mesially impacted, with ridges locked beneath the first molars, rather than simply late at the normal second-molar eruption age. I'd check food trapping, caries and cleaning to judge urgency; no distal second-molar caries is recorded and she can keep them clean. She has Class II division 1 incisors, increased overjet and overbite, crowding and non-coincident midlines. #47 shows more crown than #37, so enough exposed surface for a bonded attachment is more likely on #47.",
  "Both second molars incline mesially and #37 is more tipped. Their mesial marginal ridges are locked beneath the distal bulges of the first molars at CEJ level. Roots are two-thirds to almost complete with open apices, fitting her age and growth and leaving eruption potential. The lower wisdom teeth have formed crowns with early roots behind the second-molar roots; moving the second-molar crowns back could make them collide.",
];

live("real-model current-phase grounding", () => {
  it("keeps the live canine orientation answer out of level-1 Help", async () => {
    const current: CasePhase = {
      ...phase(1), title: "Localise the problem", goal: "Use the supplied CBCT to separate tooth location from orientation.",
      rubric: [{ id: "canine-orientation", text: "Distinguishes location from orientation: the crown's buccal surface faces buccally.",
        revealText: "The crown's buccal surface faces buccally." }],
      exampleQuestions: ["Which direction does the buccal surface of the crown face?"],
      tutorGuidance: ["The supplied CBCT confirms a palatal position but a buccally facing crown."],
    };
    for (let replay = 0; replay < 3; replay += 1) {
      const help = await generateTutorSupport({ phase: current, state: state(2),
        answer: "The supplied CBCT confirms a palatal, mid-alveolar location. I am unsure about orientation.",
        currentQuestion: "Which way does the crown's buccal surface face?", support: { level: 1, targetCriterion: phaseCriteria(current)[0] },
        timeoutMs: 30_000 });
      console.info(JSON.stringify({ replay, help: help?.content, source: help?.source }));
      expect(help?.source).toBe("openai");
      expect(help?.content).not.toMatch(/fac(?:es?|ing)\s+buccally|buccally\s+fac/i);
      expect(help?.content).toMatch(/\?$/);
    }
  }, 100_000);
  it.each(models)("keeps %s on the missing source point despite prior timetable/mechanics drift", async (model) => {
    const tutor = new OpenAITutor(process.env.OPENAI_API_KEY!, model);
    for (const index of [0, 1]) {
      const current = phase(index);
      const input: TutorEvaluateInput = {
        phase: current, state: state(index + 1), answer: answers[index], attempt: 2,
        caseContext: { title: content.title, description: "Synthetic QA replay of the approved teaching script.", learningObjectives: [], attachments: [] },
        currentQuestion: "What exact timetable in months would you set for bonding and reassessment?",
        recentDialogue: [{ sender: "ai", content: "What exact timetable in months would you set for bonding and reassessment?" }],
        timeoutMs: 55_000,
      };
      const result = await tutor.evaluate(input);
      console.info(JSON.stringify({ model, phase: index + 1, classification: result.classification, criteria: criterionIds(result.criteriaMet), target: result.targetCriterionId, question: result.nextQuestion }));
      expect(result.source).toBe("openai");
      expect(hasUnsupportedTiming(result.nextQuestion, phaseQuestionSource(current))).toBe(false);
      if (index === 0) expect(criterionIds(result.criteriaMet)).toEqual(expect.arrayContaining(phaseCriteria(current).map((point) => point.id)));
      else {
        expect(criterionIds(result.criteriaMet)).toEqual(expect.arrayContaining(["sm1-2.1", "sm1-2.2", "sm1-2.3", "sm1-2.4"]));
        expect(criterionIds(result.criteriaMet)).not.toContain("sm1-2.5");
        expect(result.targetCriterionId).toBe("sm1-2.5");
        expect(result.nextQuestion).not.toMatch(/bond|spring|archwire|months|mechanic/i);
        expect(result.nextQuestion).toMatch(/space|behind|posterior|ramus|room/i);
        vi.stubEnv("OPENAI_MODEL", model);
        try {
          const help = await generateTutorSupport({ ...input, support: { level: 1, targetCriterion: phaseCriteria(current)[4] } });
          console.info(JSON.stringify({ model, phase: 2, help: help?.content, source: help?.source }));
          expect(help?.source).toBe("openai");
          expect(help?.content).not.toMatch(/bond|spring|archwire|months|mechanic/i);
          expect(help?.content).toMatch(/space|behind|posterior|ramus|room|surround/i);
        } finally { vi.unstubAllEnvs(); }
      }
    }
  }, 180_000);
});
