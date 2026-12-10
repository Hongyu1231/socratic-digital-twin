/** Only this model family supports the minimal effort used for short Help text. */
export function tutorReasoningOptions(model: string, task: "evaluation" | "support") {
  if (!/^gpt-5(?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) return {};
  // max_output_tokens includes reasoning. Keep enough room for the structured
  // reply while retaining reasoning for multi-criterion grading.
  return { reasoning: { effort: task === "support" ? "minimal" as const : "low" as const } };
}
