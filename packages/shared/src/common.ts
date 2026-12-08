import { z } from "zod";

export function utcNow(): string {
  return new Date().toISOString();
}

export const SourceTypeSchema = z.enum([
  "background_doc",
  "product_brief",
  "interview_turn",
  "hitl_decision",
]);
export type SourceType = z.infer<typeof SourceTypeSchema>;

export const SourceAuthorityTierSchema = z.enum([
  "authoritative_sme",
  "product_charter",
  "current_doc",
  "legacy_reference",
  "unverified_inference",
]);
export type SourceAuthorityTier = z.infer<typeof SourceAuthorityTierSchema>;

export const EpistemicStatusSchema = z.enum([
  "unverified_assumption",
  "single_source",
  "corroborated",
  "contested",
  "superseded",
  "rejected",
]);
export type EpistemicStatus = z.infer<typeof EpistemicStatusSchema>;

export const RequirementTaxonomySchema = z.enum([
  // Functional
  "Functional.Workflow",
  "Functional.DataModel",
  "Functional.Integration",
  "Functional.Interface",
  "Functional.Reporting",
  // ISO/IEC 25010 Non-Functional
  "NFR.PerformanceEfficiency",
  "NFR.Security",
  "NFR.Reliability",
  "NFR.Compatibility",
  "NFR.Usability",
  "NFR.Maintainability",
  "NFR.Portability",
  "NFR.Compliance",
  "NFR.Observability",
]);
export type RequirementTaxonomy = z.infer<typeof RequirementTaxonomySchema>;

export const NFR_TAXONOMIES: RequirementTaxonomy[] = [
  "NFR.PerformanceEfficiency",
  "NFR.Security",
  "NFR.Reliability",
  "NFR.Compatibility",
  "NFR.Usability",
  "NFR.Maintainability",
  "NFR.Portability",
  "NFR.Compliance",
  "NFR.Observability",
];

export const ProvenanceRefSchema = z.object({
  source_type: SourceTypeSchema,
  source_id: z.string().min(1),
  span_or_turn_id: z.string().min(1),
  stakeholder_id: z.string().nullable().default(null),
  authority_tier: SourceAuthorityTierSchema,
  authority_weight: z.number().min(0).max(1),
  verbatim_quote: z.string().min(5).max(1200),
  extraction_confidence: z.number().min(0).max(1),
  recorded_at: z.string().default(() => utcNow()),
});
export type ProvenanceRef = z.infer<typeof ProvenanceRefSchema>;

export const BiTemporalMetadataSchema = z.object({
  recorded_at: z.string().default(() => utcNow()),
  invalidated_at: z.string().nullable().default(null),
  valid_from: z.string().nullable().default(null),
  valid_to: z.string().nullable().default(null),
  extractor_version: z.string().default("v1.0"),
});
export type BiTemporalMetadata = z.infer<typeof BiTemporalMetadataSchema>;
