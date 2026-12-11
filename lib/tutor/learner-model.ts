import type { Classification, LearnerState, MemoryPatch, PhaseLearnerEvidence } from "@/lib/domain";

export const EVIDENCE_FIELDS = ["strengths", "weaknesses", "previousErrors"] as const;
export type EvidenceField = typeof EVIDENCE_FIELDS[number];

/**
 * Optional criterion provenance for phase-scoped learner evidence.
 *
 * Keys are the exact (unlabelled) evidence strings and values are the rubric
 * criterion IDs that the string describes. This lives beside the legacy string
 * arrays so old persisted learner states remain readable and unscoped legacy
 * feedback is never guessed into a phase.
 */
export type CriterionLinks = Partial<Record<
  EvidenceField,
  Readonly<Record<string, readonly string[]>>
>>;

export interface LearnerEvidenceScope {
  phaseOrder: number;
  phaseComplete: boolean;
  phaseCriteriaComplete?: boolean;
  /** IDs evidenced by the learner's current answer/progression, never by a reveal. */
  metCriterionIds?: readonly string[];
  /** Text-to-criterion links for evidence added on this merge. */
  criterionLinks?: CriterionLinks;
}

type PhaseEvidenceLedger = PhaseLearnerEvidence & { criterionLinks?: CriterionLinks };
type PhaseEvidenceRecord = Record<string, PhaseEvidenceLedger>;

const STOP_WORDS = new Set([
  "a", "an", "and", "as", "at", "be", "compared", "compare", "did", "does", "for", "from",
  "has", "have", "identified", "in", "is", "it", "need", "needed", "needs", "of", "on", "should",
  "the", "their", "to", "was", "with", "would", "phase", "reasoning",
]);

const uniqueRecent = (values: string[], limit = 8) =>
  [...new Set(values.map((item) => item.trim()).filter(Boolean))].slice(-limit);

function conceptTokens(value: string) {
  return new Set(value.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/)
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token)));
}

export function describesSameConcept(left: string, right: string) {
  const leftPhase = left.match(/^Phase (\d+):/i)?.[1];
  const rightPhase = right.match(/^Phase (\d+):/i)?.[1];
  // Evidence for one goal must not erase a different phase's open gap.
  // Unscoped legacy evidence is also intentionally kept separate from newer
  // phase-scoped evidence because its original phase cannot be recovered.
  if (leftPhase !== rightPhase && (leftPhase || rightPhase)) return false;
  const a = conceptTokens(left);
  const b = conceptTokens(right);
  if (!a.size || !b.size) return false;
  const overlap = [...a].filter((token) => b.has(token)).length;
  return overlap >= 2 && overlap / Math.min(a.size, b.size) >= 0.6;
}

function trimmedUnique(values: readonly string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function criterionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return trimmedUnique(value.filter((item): item is string => typeof item === "string"));
}

function unlabelledEvidence(value: string) {
  return value.match(/^Phase \d+:\s*(.+)$/i)?.[1]?.trim() ?? value.trim();
}

function cloneCriterionLinks(value: unknown): CriterionLinks | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const links: Partial<Record<EvidenceField, Record<string, string[]>>> = {};
  for (const field of EVIDENCE_FIELDS) {
    const fieldValue = source[field];
    if (!fieldValue || typeof fieldValue !== "object") continue;
    const fieldLinks: Record<string, string[]> = {};
    for (const [rawText, rawIds] of Object.entries(fieldValue as Record<string, unknown>)) {
      const text = unlabelledEvidence(rawText);
      const ids = criterionIds(rawIds);
      if (text && ids.length) fieldLinks[text] = ids;
    }
    if (Object.keys(fieldLinks).length) links[field] = fieldLinks;
  }
  return Object.keys(links).length ? links : undefined;
}

function linksForText(entry: PhaseEvidenceLedger, field: EvidenceField, value: string) {
  const links = entry.criterionLinks?.[field];
  if (!links) return [];
  const candidate = unlabelledEvidence(value);
  const exact = links[candidate];
  if (exact) return [...exact];
  const prefixed = Object.entries(links).find(([text]) => unlabelledEvidence(text) === candidate);
  return prefixed ? [...prefixed[1]] : [];
}

function linksForScope(links: CriterionLinks | undefined, field: EvidenceField, value: string) {
  const fieldLinks = links?.[field];
  if (!fieldLinks) return [];
  const candidate = unlabelledEvidence(value);
  const exact = fieldLinks[candidate];
  if (exact) return [...exact];
  const match = Object.entries(fieldLinks).find(([text]) => unlabelledEvidence(text) === candidate);
  return match ? [...match[1]] : [];
}

function addLinks(entry: PhaseEvidenceLedger, field: EvidenceField, value: string, ids: readonly string[]) {
  const cleanIds = criterionIds(ids);
  if (!cleanIds.length) return;
  const candidate = unlabelledEvidence(value);
  const existing = linksForText(entry, field, candidate);
  const fieldLinks = entry.criterionLinks?.[field] as Record<string, string[]> | undefined;
  const nextFieldLinks = fieldLinks ?? {};
  nextFieldLinks[candidate] = trimmedUnique([...existing, ...cleanIds]);
  entry.criterionLinks = { ...entry.criterionLinks, [field]: nextFieldLinks };
}

function removeLinks(entry: PhaseEvidenceLedger, field: EvidenceField, value: string) {
  const links = entry.criterionLinks?.[field];
  if (!links) return;
  const candidate = unlabelledEvidence(value);
  const next = Object.fromEntries(Object.entries(links)
    .filter(([text]) => unlabelledEvidence(text) !== candidate));
  const criterionLinks = { ...entry.criterionLinks };
  if (Object.keys(next).length) criterionLinks[field] = next;
  else delete criterionLinks[field];
  if (Object.keys(criterionLinks).length) entry.criterionLinks = criterionLinks;
  else delete entry.criterionLinks;
}

function linkedIdsCompatible(left: readonly string[], right: readonly string[]) {
  if (!left.length || !right.length) return !left.length && !right.length;
  return left.some((id) => right.includes(id));
}

/** Dedupe same-concept entries without merging distinct criterion provenance. */
function dedupePhaseField(entry: PhaseEvidenceLedger, field: EvidenceField, values: readonly string[], limit = 8) {
  const result: string[] = [];
  for (const rawValue of values) {
    const value = rawValue.trim();
    if (!value) continue;
    const index = result.findIndex((existing) => {
      if (!describesSameConcept(existing, value)) return false;
      return linkedIdsCompatible(linksForText(entry, field, existing), linksForText(entry, field, value));
    });
    if (index < 0) {
      result.push(value);
      continue;
    }
    const previous = result[index];
    const mergedIds = trimmedUnique([...linksForText(entry, field, previous), ...linksForText(entry, field, value)]);
    result[index] = value;
    if (mergedIds.length) addLinks(entry, field, value, mergedIds);
    if (previous !== value) removeLinks(entry, field, previous);
  }
  return result.slice(-limit);
}

function dedupeValues(values: readonly string[], limit = 8) {
  const result: string[] = [];
  for (const rawValue of values) {
    const value = rawValue.trim();
    if (!value) continue;
    const index = result.findIndex((existing) => describesSameConcept(existing, value));
    if (index < 0) result.push(value);
    else result[index] = value;
  }
  return result.slice(-limit);
}

export function mergeLearnerEvidence(
  state: LearnerState,
  patch: MemoryPatch,
  classification: Classification,
  scope?: LearnerEvidenceScope,
) {
  if (scope) return mergePhaseEvidence(state, patch, classification, scope);
  let strengths = uniqueRecent([...state.strengths, ...patch.addStrengths]);
  let weaknesses = uniqueRecent([...state.weaknesses, ...patch.addWeaknesses]);
  let previousErrors = uniqueRecent([...state.previousErrors, ...patch.addErrors]);

  for (const strength of patch.addStrengths) {
    weaknesses = weaknesses.filter((item) => !describesSameConcept(strength, item));
    previousErrors = previousErrors.filter((item) => !describesSameConcept(strength, item));
  }

  if (classification !== "correct") {
    for (const gap of [...patch.addWeaknesses, ...patch.addErrors]) {
      strengths = strengths.filter((item) => !describesSameConcept(gap, item));
    }
  }

  weaknesses = weaknesses.filter((weakness) =>
    !strengths.some((strength) => describesSameConcept(strength, weakness)),
  );
  previousErrors = previousErrors.filter((error) =>
    !strengths.some((strength) => describesSameConcept(strength, error)),
  );

  return { strengths, weaknesses, previousErrors, phaseEvidence: state.phaseEvidence };
}

function flattenPhaseEvidence(phaseEvidence: PhaseEvidenceRecord) {
  const entries = Object.entries(phaseEvidence);
  const labelled = (key: string, text: string) => key === "legacy"
    ? text : `Phase ${key}: ${text.replace(/^Phase \d+:\s*/i, "")}`;
  return {
    strengths: dedupeValues(entries.flatMap(([key, entry]) => entry.strengths.map((text) => labelled(key, text)))),
    weaknesses: dedupeValues(entries.flatMap(([key, entry]) => entry.completed ? [] : entry.weaknesses.map((text) => labelled(key, text)))),
    previousErrors: dedupeValues(entries.flatMap(([key, entry]) => entry.completed ? [] : entry.previousErrors.map((text) => labelled(key, text)))),
    phaseEvidence,
  };
}

function phaseEvidenceOwner(value: string) {
  const match = value.match(/^Phase (\d+):\s*(.+)$/i);
  if (!match) return null;
  return { key: String(Number(match[1])), value: match[2].trim() };
}

function emptyPhaseEvidence(): PhaseEvidenceLedger {
  return { strengths: [], weaknesses: [], previousErrors: [], completed: false };
}

function phaseKey(value: string) {
  return /^\d+$/.test(value) ? String(Number(value)) : null;
}

function evidenceWithLegacy(state: LearnerState): PhaseEvidenceRecord {
  const entries: PhaseEvidenceRecord = {};
  const sourceEntries = Object.entries(state.phaseEvidence ?? {});

  // Copy the persisted ledger before migrating projections so reconciliation
  // remains pure and repeated reloads cannot accumulate duplicate evidence.
  for (const [sourceKey, source] of sourceEntries) {
    const key = sourceKey === "legacy" ? sourceKey : phaseKey(sourceKey) ?? sourceKey;
    const criterionLinks = cloneCriterionLinks((source as PhaseEvidenceLedger).criterionLinks);
    entries[key] = {
      strengths: [...source.strengths],
      weaknesses: [...source.weaknesses],
      previousErrors: [...source.previousErrors],
      completed: source.completed,
      ...(criterionLinks ? { criterionLinks } : {}),
    };
  }

  const addToPhase = (key: string, field: EvidenceField, value: string, linkedIds: readonly string[] = []) => {
    const entry = entries[key] ?? (entries[key] = emptyPhaseEvidence());
    // A completed phase may retain its strengths, but its old gaps/errors are
    // historical and must never be resurrected by a flattened legacy view.
    if (entry.completed && field !== "strengths") return;
    const candidate = unlabelledEvidence(value);
    if (!candidate) return;
    if (!entry[field].some((item) => unlabelledEvidence(item) === candidate)) entry[field].push(candidate);
    addLinks(entry, field, candidate, linkedIds);
  };

  // Explicit Phase N: prefixes carry enough provenance to migrate old
  // top-level evidence conservatively, including evidence already parked in
  // a legacy bucket by an earlier ledger version.
  for (const [sourceKey, source] of sourceEntries) {
    const numericSourceKey = phaseKey(sourceKey);
    for (const field of EVIDENCE_FIELDS) {
      for (const value of source[field]) {
        const owner = phaseEvidenceOwner(value);
        if (owner) {
          addToPhase(owner.key, field, owner.value, linksForText(source as PhaseEvidenceLedger, field, owner.value));
        } else if (numericSourceKey) {
          addToPhase(numericSourceKey, field, value, linksForText(source as PhaseEvidenceLedger, field, value));
        }
      }
    }
  }

  const legacy = entries.legacy ?? emptyPhaseEvidence();
  for (const field of EVIDENCE_FIELDS) {
    const retained = legacy[field].filter((value) => !phaseEvidenceOwner(value));
    legacy[field] = retained;
  }

  // Top-level arrays are the persisted projection used by legacy sessions.
  // Backfill only values not already represented, while never re-adding a
  // prefixed gap/error to a phase whose ledger says it is complete.
  for (const field of EVIDENCE_FIELDS) {
    for (const value of state[field]) {
      const owner = phaseEvidenceOwner(value);
      if (owner) {
        addToPhase(owner.key, field, owner.value);
      } else if (!Object.values(entries).some((entry) =>
        entry[field].some((item) => unlabelledEvidence(item) === value.trim()),
      )) {
        legacy[field].push(value.trim());
      }
    }
  }

  if (EVIDENCE_FIELDS.some((field) => legacy[field].length) || legacy.criterionLinks) entries.legacy = legacy;
  else if (entries.legacy && !sourceEntries.some(([key]) => key === "legacy")) delete entries.legacy;
  for (const entry of Object.values(entries)) {
    for (const field of EVIDENCE_FIELDS) entry[field] = dedupePhaseField(entry, field, entry[field]);
  }
  return entries;
}

function mergePhaseEvidence(
  state: LearnerState,
  patch: MemoryPatch,
  classification: Classification,
  scope: LearnerEvidenceScope,
): Pick<LearnerState, "strengths" | "weaknesses" | "previousErrors" | "phaseEvidence"> {
  // Preserve unscoped legacy feedback instead of guessing which goal it came from.
  const phaseEvidence = evidenceWithLegacy(state);
  const key = String(scope.phaseOrder);
  const previous = phaseEvidence[key] ?? emptyPhaseEvidence();
  // The incomplete supported-exit path needs criterion-aware reconciliation
  // even when a caller has no link map for this turn. A fully independent,
  // legacy phase keeps the historical phaseComplete fallback unless explicit
  // links opt it into strict unresolved-gap preservation.
  const criterionAware = scope.criterionLinks !== undefined
    || (scope.metCriterionIds !== undefined && !scope.phaseComplete);
  const metCriterionIds = new Set(criterionIds(scope.metCriterionIds));
  for (const field of EVIDENCE_FIELDS) {
    const links = scope.criterionLinks?.[field];
    if (!links) continue;
    for (const [text, ids] of Object.entries(links)) addLinks(previous, field, text, ids);
  }

  // A criterion evidenced by the learner's answer authoritatively resolves a
  // linked gap even when the phase exits through tutor support. Unlinked gaps
  // are intentionally retained: phase completion alone cannot prove them met.
  for (const field of ["weaknesses", "previousErrors"] as const) {
    const unresolved = previous[field].filter((value) => {
      const linked = linksForText(previous, field, value);
      // A compound gap remains open until every criterion it names has been
      // evidenced. This prevents a broad model-generated sentence from being
      // erased when only one part of it was addressed.
      const resolved = linked.length > 0 && linked.every((id) => metCriterionIds.has(id));
      if (resolved) removeLinks(previous, field, value);
      return !resolved;
    });
    previous[field] = unresolved;
  }

  const patchWeaknesses = [...patch.addWeaknesses];
  const patchErrors = [...patch.addErrors];
  const patchStrengths = [...patch.addStrengths];
  for (const [field, values] of [["weaknesses", patchWeaknesses], ["previousErrors", patchErrors], ["strengths", patchStrengths]] as const) {
    for (const value of values) addLinks(previous, field, value, linksForScope(scope.criterionLinks, field, value));
  }
  previous.weaknesses = dedupePhaseField(previous, "weaknesses", [...previous.weaknesses, ...patchWeaknesses]);
  previous.previousErrors = dedupePhaseField(previous, "previousErrors", [...previous.previousErrors, ...patchErrors]);
  previous.strengths = dedupePhaseField(previous, "strengths", [...previous.strengths, ...patchStrengths]);

  // The current patch may itself contain a newly recorded gap and a met
  // criterion (for example a partial answer that fixes one point while
  // exposing another). Apply the same authoritative criterion rule to it.
  for (const field of ["weaknesses", "previousErrors"] as const) {
    previous[field] = previous[field].filter((value) => {
      const linked = linksForText(previous, field, value);
      const resolved = linked.length > 0 && linked.every((id) => metCriterionIds.has(id));
      if (resolved) removeLinks(previous, field, value);
      return !resolved;
    });
  }

  // Criterion-linked gaps are resolved solely by metCriterionIds above. An
  // unlinked gap remains honest, so a same-concept strength is withheld rather
  // than silently erasing that unresolved gap.
  previous.strengths = previous.strengths.filter((strength) =>
    ![...previous.weaknesses, ...previous.previousErrors].some((gap) => {
      const linked = linksForText(previous, previous.weaknesses.includes(gap) ? "weaknesses" : "previousErrors", gap);
      return !linked.length && describesSameConcept(strength, gap);
    }),
  );

  const phaseFinished = scope.phaseCriteriaComplete === true
    || (classification === "correct" && scope.phaseComplete);
  // Once every required criterion is independently evidenced, the rubric is
  // authoritative for this phase even if the answer label is only partial or
  // the learner arrived through support. A wrong answer must not use a stale
  // progress snapshot to erase an unresolved gap. Legacy evidence remains in
  // its separate bucket and is never cleared here.
  const criteriaAuthoritativelyComplete = scope.phaseCriteriaComplete === true
    && classification !== "wrong";
  if (criteriaAuthoritativelyComplete) {
    for (const field of ["weaknesses", "previousErrors"] as const) {
      for (const value of previous[field]) removeLinks(previous, field, value);
      previous[field] = [];
    }
  }
  // Keep the historical phaseComplete fallback only when no criterion-aware
  // scope was supplied. New callers must retain any unlinked open gaps.
  const completed = !criterionAware && phaseFinished
    ? true
    : phaseFinished && previous.weaknesses.length === 0 && previous.previousErrors.length === 0;
  if (!criterionAware && phaseFinished) {
    previous.weaknesses = [];
    previous.previousErrors = [];
  }
  previous.completed = completed;
  phaseEvidence[key] = previous;
  return flattenPhaseEvidence(phaseEvidence);
}

export function reconcileLearnerStateEvidence(state: LearnerState): LearnerState {
  if (state.phaseEvidence) return { ...state, ...flattenPhaseEvidence(evidenceWithLegacy(state)) };
  const evidence = mergeLearnerEvidence(state, {
    addErrors: [],
    addStrengths: [],
    addWeaknesses: [],
    masteryDelta: 0,
  }, "correct");
  return { ...state, ...evidence };
}

export function removeSummaryContradictions(strengths: string[], weaknesses: string[]) {
  const cleanStrengths = uniqueRecent(strengths, 5);
  const cleanWeaknesses = dedupeValues(uniqueRecent(weaknesses, 8), 5).filter((weakness) =>
    !cleanStrengths.some((strength) => describesSameConcept(strength, weakness)),
  );
  return { strengths: cleanStrengths, weaknesses: cleanWeaknesses };
}
