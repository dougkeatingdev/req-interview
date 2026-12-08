import { z } from "zod";
import { BiTemporalMetadataSchema, utcNow } from "./common.ts";

export const ConflictTypeSchema = z.enum([
  "direct_contradiction",
  "metric_threshold_mismatch",
  "scope_disagreement",
  "legacy_vs_target",
  "regulatory_violation",
]);
export type ConflictType = z.infer<typeof ConflictTypeSchema>;

export const ConflictSeveritySchema = z.enum(["blocking", "high", "moderate", "low"]);
export type ConflictSeverity = z.infer<typeof ConflictSeveritySchema>;

export const ConflictStatusSchema = z.enum([
  "open",
  "probed_in_interview",
  "escalated_hitl",
  "resolved",
]);
export type ConflictStatus = z.infer<typeof ConflictStatusSchema>;

export const CompetingPositionSchema = z.object({
  position_id: z.string().min(1),
  claim_ids: z.array(z.string().uuid()).min(1),
  advocating_stakeholder_ids: z.array(z.string()).default([]),
  effective_authority_weight: z.number().min(0).max(1),
  summary: z.string().min(10),
  architectural_impact: z.string().min(10),
});
export type CompetingPosition = z.infer<typeof CompetingPositionSchema>;

export const AdjudicationDecisionSchema = z
  .object({
    decision_id: z.string().regex(/^DEC-\d{4,}$/, "decision_id must match DEC-0001 format"),
    decided_by_stakeholder_id: z.string().min(1),
    winning_position_id: z.string().nullable().default(null),
    compromise_claim_id: z.string().uuid().nullable().default(null),
    rationale: z.string().min(15),
    decided_at: z.string().default(() => utcNow()),
  })
  .superRefine((data, ctx) => {
    if (data.winning_position_id === null && data.compromise_claim_id === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Decision must select a winning_position_id or a compromise_claim_id",
        path: ["winning_position_id"],
      });
    }
  });
export type AdjudicationDecision = z.infer<typeof AdjudicationDecisionSchema>;

export const ConflictSchema = z
  .object({
    conflict_id: z.string().regex(/^CONF-\d{4,}$/, "conflict_id must match CONF-0001 format"),
    conflict_type: ConflictTypeSchema,
    severity: ConflictSeveritySchema,
    status: ConflictStatusSchema.default("open"),
    revision: z.number().int().min(1).default(1),
    affected_entity_ids: z.array(z.string()).min(1),
    conflict_axis: z.string().min(1),
    summary: z.string().min(15),
    positions: z.array(CompetingPositionSchema).min(2),
    recommended_adjudicator_role: z.string().min(1),
    decision: AdjudicationDecisionSchema.nullable().default(null),
    temporal: BiTemporalMetadataSchema.default(() => ({
      recorded_at: new Date().toISOString(),
      invalidated_at: null,
      valid_from: null,
      valid_to: null,
      extractor_version: "v1.0",
    })),
  })
  .superRefine((data, ctx) => {
    const allClaims = data.positions.flatMap((p) => p.claim_ids);
    if (new Set(allClaims).size < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Conflict must involve at least 2 distinct Claim IDs",
        path: ["positions"],
      });
    }
    if (data.status === "resolved" && data.decision === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "RESOLVED conflict must attach an AdjudicationDecision",
        path: ["decision"],
      });
    }
    if (data.decision && data.decision.winning_position_id) {
      const validIds = new Set(data.positions.map((p) => p.position_id));
      if (!validIds.has(data.decision.winning_position_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "winning_position_id must match one of the conflict positions",
          path: ["decision", "winning_position_id"],
        });
      }
    }
  });
export type Conflict = z.infer<typeof ConflictSchema>;
