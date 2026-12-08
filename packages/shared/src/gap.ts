import { z } from "zod";
import { BiTemporalMetadataSchema, RequirementTaxonomySchema } from "./common.ts";

export const GapStatusSchema = z.enum([
  "open",
  "scheduled",
  "in_progress",
  "partially_answered",
  "deferred_wrong_sme",
  "resolved",
  "waived_out_of_scope",
]);
export type GapStatus = z.infer<typeof GapStatusSchema>;

export const GapOriginSchema = z.enum([
  "charter_skeleton",
  "nfr_checklist",
  "legacy_doc_assumption",
  "emergent_interview",
  "dependency_trigger",
]);
export type GapOrigin = z.infer<typeof GapOriginSchema>;

export const VOIBreakdownSchema = z.object({
  business_risk: z.number().min(0).max(1),
  architectural_blast_radius: z.number().min(0).max(1),
  uncertainty_level: z.number().min(0).max(1),
  downstream_unblock_factor: z.number().min(0).max(1),
});
export type VOIBreakdown = z.infer<typeof VOIBreakdownSchema>;

export function computeVoiScore(v: VOIBreakdown): number {
  return Number(
    (
      0.35 * v.architectural_blast_radius +
      0.3 * v.business_risk +
      0.2 * v.uncertainty_level +
      0.15 * v.downstream_unblock_factor
    ).toFixed(4)
  );
}

export const KnowledgeGapSchema = z
  .object({
    gap_id: z.string().regex(/^GAP-\d{4,}$/, "gap_id must match GAP-0001 format"),
    taxonomy: RequirementTaxonomySchema,
    origin: GapOriginSchema,
    title: z.string().min(5).max(160),
    description: z.string().min(15),
    target_entity_ids: z.array(z.string()).default([]),
    legacy_assumption_claim_id: z.string().uuid().nullable().default(null),
    draft_question: z.string().min(10),
    voi_inputs: VOIBreakdownSchema,
    voi_score: z.number().min(0).max(1).optional(),
    depends_on_gap_ids: z.array(z.string()).default([]),
    blocks_gap_ids: z.array(z.string()).default([]),
    target_roles: z.array(z.string()).min(1),
    assigned_stakeholder_ids: z.array(z.string()).default([]),
    excluded_stakeholder_ids: z.array(z.string()).default([]),
    probe_count: z.number().int().min(0).default(0),
    max_probe_depth: z.number().int().min(1).max(4).default(2),
    status: GapStatusSchema.default("open"),
    resolved_by_claim_ids: z.array(z.string().uuid()).default([]),
    waiver_rationale: z.string().nullable().default(null),
    temporal: BiTemporalMetadataSchema.default(() => ({
      recorded_at: new Date().toISOString(),
      invalidated_at: null,
      valid_from: null,
      valid_to: null,
      extractor_version: "v1.0",
    })),
  })
  .transform((g) => ({
    ...g,
    voi_score: computeVoiScore(g.voi_inputs),
  }))
  .superRefine((data, ctx) => {
    if (data.status === "resolved" && data.resolved_by_claim_ids.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "RESOLVED gap must link to at least one Claim ID",
        path: ["resolved_by_claim_ids"],
      });
    }
    if (data.status === "waived_out_of_scope" && !data.waiver_rationale) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "WAIVED_OUT_OF_SCOPE gap requires a waiver_rationale",
        path: ["waiver_rationale"],
      });
    }
    if (data.depends_on_gap_ids.includes(data.gap_id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Gap cannot depend on itself",
        path: ["depends_on_gap_ids"],
      });
    }
  });
export type KnowledgeGap = z.infer<typeof KnowledgeGapSchema>;
