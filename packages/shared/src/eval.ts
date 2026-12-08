import { z } from "zod";
import { QuantifiedMetricSchema } from "./claim.ts";
import { RequirementTaxonomySchema } from "./common.ts";
import { ConflictSeveritySchema, ConflictTypeSchema } from "./conflict.ts";
import { EARSRequirementSchema } from "./requirement.ts";

export const DisclosureModeSchema = z.enum([
  "voluntary",
  "direct_ask",
  "requires_probe",
  "emergent_hint",
]);
export type DisclosureMode = z.infer<typeof DisclosureModeSchema>;

export const HiddenFactSchema = z.object({
  fact_id: z.string().regex(/^FACT-\d{3,}$/),
  gold_req_ids: z.array(z.string()).default([]),
  entity_name: z.string(),
  aspect: z.string(),
  taxonomy: RequirementTaxonomySchema,
  exact_truth: z.string().min(10),
  metric: QuantifiedMetricSchema.nullable().default(null),
  disclosure_mode: DisclosureModeSchema.default("direct_ask"),
  vague_decoy: z.string().nullable().default(null),
  is_out_of_scope_trap: z.boolean().default(false),
  revises_fact_id: z.string().nullable().default(null),
  revision_trigger_turn: z.number().int().nullable().default(null),
});
export type HiddenFact = z.infer<typeof HiddenFactSchema>;

export const BehavioralProfileSchema = z.object({
  verbosity: z.enum(["terse", "balanced", "rambling"]).default("balanced"),
  cooperativeness: z.enum(["high", "guarded", "impatient"]).default("high"),
  fatigue_onset_turn: z.number().int().default(10),
  multi_intent_tendency: z.number().min(0).max(1).default(0.25),
});
export type BehavioralProfile = z.infer<typeof BehavioralProfileSchema>;

export const SimulatedSMEPersonaSchema = z.object({
  stakeholder_id: z.string(),
  name: z.string(),
  role: z.string(),
  department: z.string(),
  domain_authority_map: z.record(z.string(), z.number().min(0).max(1)),
  behavior: BehavioralProfileSchema.default({}),
  known_facts: z.array(HiddenFactSchema).min(1),
  redirect_map: z.record(z.string(), z.string()).default({}),
});
export type SimulatedSMEPersona = z.infer<typeof SimulatedSMEPersonaSchema>;

export const SyntheticBackgroundDocSchema = z.object({
  doc_id: z.string(),
  title: z.string(),
  content: z.string(),
  expected_relevance_tier: z.enum([
    "authoritative",
    "legacy_reference",
    "tangential",
    "out_of_scope",
  ]),
  embedded_facts: z.array(HiddenFactSchema).default([]),
});
export type SyntheticBackgroundDoc = z.infer<typeof SyntheticBackgroundDocSchema>;

export const InjectedConflictSpecSchema = z.object({
  case_id: z.string(),
  is_true_conflict: z.boolean(),
  negative_control_kind: z
    .enum(["same_sme_revision", "legacy_override", "distinct_conditions"])
    .nullable()
    .default(null),
  expected_conflict_type: ConflictTypeSchema.nullable().default(null),
  expected_severity: ConflictSeveritySchema.nullable().default(null),
  entity_name: z.string(),
  conflict_axis: z.string(),
  fact_id_a: z.string(),
  fact_id_b: z.string(),
  ground_truth_winning_fact_id: z.string().nullable().default(null),
});
export type InjectedConflictSpec = z.infer<typeof InjectedConflictSpecSchema>;

export const BenchmarkScenarioSchema = z.object({
  scenario_id: z.string(),
  name: z.string(),
  description: z.string().default(""),
  product_brief: z.string(),
  charter_non_goals: z.array(z.string()),
  applicable_nfrs: z.array(RequirementTaxonomySchema),
  background_docs: z.array(SyntheticBackgroundDocSchema),
  personas: z.array(SimulatedSMEPersonaSchema),
  injected_conflicts: z.array(InjectedConflictSpecSchema),
  gold_requirements: z.array(EARSRequirementSchema),
  gold_parking_lot_fact_ids: z.array(z.string()).default([]),
});
export type BenchmarkScenario = z.infer<typeof BenchmarkScenarioSchema>;

export const EvaluationScorecardSchema = z.object({
  scenario_id: z.string(),
  scenario_name: z.string().default(""),
  run_at: z.string().default(() => new Date().toISOString()),
  // 1. Recall & Containment
  functional_recall: z.number(),
  nfr_recall: z.number(),
  probe_unlock_rate: z.number(),
  scope_containment_rate: z.number(),
  // 2. Efficiency & Hygiene
  turns_per_gold_req: z.number(),
  redundant_question_rate: z.number(),
  budget_compliance_rate: z.number(),
  // 3. Conflict Detection
  conflict_precision: z.number(),
  conflict_recall: z.number(),
  conflict_f1: z.number(),
  negative_control_specificity: z.number(),
  // 4. EARS Spec Fidelity
  numeric_exactness_rate: z.number(),
  linter_pass_rate: z.number(),
  hallucination_rate: z.number(),
  provenance_grounding_rate: z.number(),
  // Diagnostics
  total_sme_turns: z.number().int().default(0),
  predicted_req_count: z.number().int().default(0),
  detected_conflict_count: z.number().int().default(0),
  parking_lot_count: z.number().int().default(0),
});
export type EvaluationScorecard = z.infer<typeof EvaluationScorecardSchema>;
