import { describe, expect, it } from "vitest";
import { tutorReasoningOptions } from "./openai-options";

describe("model-specific tutor reasoning effort", () => {
  it.each(["gpt-5.6-sol", "gpt-5.6-sol-2026-01-01", "gpt-5.6"]) (
    "uses low effort for both evaluation and support with %s",
    (model) => {
      expect(tutorReasoningOptions(model, "evaluation")).toEqual({ reasoning: { effort: "low" } });
      expect(tutorReasoningOptions(model, "support")).toEqual({ reasoning: { effort: "low" } });
    },
  );

  it("keeps existing GPT-5 and unrelated model behavior", () => {
    expect(tutorReasoningOptions("gpt-5-mini", "evaluation")).toEqual({ reasoning: { effort: "low" } });
    expect(tutorReasoningOptions("gpt-5-mini", "support")).toEqual({ reasoning: { effort: "minimal" } });
    expect(tutorReasoningOptions("gpt-4.1-mini", "support")).toEqual({});
    expect(tutorReasoningOptions("gpt-5.60-sol", "evaluation")).toEqual({});
  });
});
