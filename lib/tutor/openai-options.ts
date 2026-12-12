/** Use model-specific effort values; GPT-5.6 does not support minimal. */
export function tutorReasoningOptions(model: string, task: "evaluation" | "support") {
  if (/^gpt-5\.6(?:-(?:sol|mini|nano))?(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) {
    return { reasoning: { effort: "low" as const } };
  }
  if (!/^gpt-5(?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) return {};
  // max_output_tokens includes reasoning. Keep enough room for the structured
  // reply while retaining reasoning for multi-criterion grading.
  return { reasoning: { effort: task === "support" ? "minimal" as const : "low" as const } };
}
