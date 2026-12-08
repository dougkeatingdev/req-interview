import { z } from "zod";
import { RequirementTaxonomySchema, utcNow } from "./common.ts";

export const RelevanceTierSchema = z.enum([
  "authoritative",
  "legacy_reference",
  "tangential",
  "out_of_scope",
]);
export type RelevanceTier = z.infer<typeof RelevanceTierSchema>;

export const DomainTriggerSchema = z.enum([
  "handles_pii_or_phi",
  "financial_transactions",
  "external_third_party_apis",
  "offline_or_mobile_usage",
  "high_concurrency_public",
  "safety_critical_operations",
  "regulated_compliance",
]);
export type DomainTrigger = z.infer<typeof DomainTriggerSchema>;

export const CharteredCapabilitySchema = z.object({
  temp_id: z.string().regex(/^CAP-\d{3,}$/),
  canonical_name: z.string().min(2),
  summary: z.string().min(5),
  primary_actors: z.array(z.string()).min(1),
  mentioned_external_systems: z.array(z.string()).default([]),
  criticality: z.enum(["core", "supporting"]).default("core"),
});
export type CharteredCapability = z.infer<typeof CharteredCapabilitySchema>;

export const ScopeCharterSchema = z.object({
  charter_id: z.string().regex(/^CHARTER-\d{3,}$/),
  project_id: z.string().min(1),
  version: z.number().int().min(1).default(1),
  product_name: z.string().min(2),
  problem_statement: z.string().min(20),
  objectives: z.array(z.string()).min(1),
  in_scope_boundaries: z.array(z.string()).min(1),
  explicit_non_goals: z.array(z.string()).default([]),
  target_capabilities: z.array(CharteredCapabilitySchema).min(1),
  domain_triggers: z.array(DomainTriggerSchema).default([]),
  approved_by_pm: z.boolean().default(false),
  created_at: z.string().default(() => utcNow()),
});
export type ScopeCharter = z.infer<typeof ScopeCharterSchema>;

export const ParsedDocumentSpanSchema = z.object({
  span_id: z.string().min(1),
  doc_id: z.string().min(1),
  filename: z.string().min(1),
  file_hash: z.string().min(1),
  ordinal: z.number().int().min(0),
  headings: z.array(z.string()).default([]),
  page_numbers: z.array(z.number().int()).default([]),
  bounding_boxes: z.array(z.record(z.unknown())).default([]),
  contains_table: z.boolean().default(false),
  raw_text: z.string(),
  contextualized_text: z.string(),
  text_hash: z.string(),
});
export type ParsedDocumentSpan = z.infer<typeof ParsedDocumentSpanSchema>;

export const SpanRelevanceAssessmentSchema = z.object({
  span_id: z.string().min(1),
  relevance_tier: RelevanceTierSchema,
  applicability_score: z.number().min(0).max(1),
  matched_capability_ids: z.array(z.string()).default([]),
  violates_non_goal: z.string().nullable().default(null),
  temporal_signal: z.enum(["target_state", "current_prod", "deprecated_legacy", "unknown"]),
  rationale: z.string().max(280),
});
export type SpanRelevanceAssessment = z.infer<typeof SpanRelevanceAssessmentSchema>;

export const CoverageSlotStatusSchema = z.enum([
  "uncovered",
  "legacy_only",
  "conflicting_docs",
  "authoritative_partial",
  "authoritative_complete",
]);
export type CoverageSlotStatus = z.infer<typeof CoverageSlotStatusSchema>;

export const CoverageMatrixSlotSchema = z.object({
  slot_id: z.string().min(1),
  target_entity_id: z.string().min(1),
  target_entity_name: z.string().min(1),
  taxonomy: RequirementTaxonomySchema,
  dimension: z.string().min(1),
  default_target_roles: z.array(z.string()),
  status: CoverageSlotStatusSchema.default("uncovered"),
  matched_claim_ids: z.array(z.string().uuid()).default([]),
  legacy_claim_id: z.string().uuid().nullable().default(null),
  has_quantified_metric: z.boolean().default(false),
});
export type CoverageMatrixSlot = z.infer<typeof CoverageMatrixSlotSchema>;
