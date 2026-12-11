import type { SessionSummary } from "@/lib/domain";
import type { StudentPhase } from "@/lib/student-contract";

export function phaseCompletionLabel(phase: StudentPhase, currentPhase: number, summary: SessionSummary): string {
  const progress = phase.phaseProgress;
  const confirmedSupported = summary.supportedPhases?.includes(phase.order);
  const supported = progress?.completedWithSupport || confirmedSupported;
  const evidenced = progress && progress.criteriaTotal > 0 && progress.criteriaMet >= progress.criteriaTotal;
  // A reveal records support immediately, before the learner applies it. Only
  // confirmed completion in the summary, progression, or full evidence can
  // promote the current phase to a completed outcome.
  if (!summary.completedAllPhases && phase.order >= currentPhase && !confirmedSupported && !evidenced) return "Not completed";
  if (supported) return "Completed with tutor support";
  if (evidenced) return "Completed independently";
  // Legacy sessions can be complete without v2 evidence/support metadata.
  return "Completed (support not recorded)";
}
