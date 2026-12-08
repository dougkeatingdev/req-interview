import { z } from "zod";
import { QuantifiedMetricSchema } from "./claim.ts";
import { RequirementTaxonomySchema, utcNow } from "./common.ts";
import { ConflictSeveritySchema, ConflictTypeSchema } from "./conflict.ts";

export const AdjudicationActionSchema = z.enum([
  "select_position",
  "create_compromise",
  "request_clarification",
  "defer_to_parking_lot",
]);
export type AdjudicationAction = z.infer<typeof AdjudicationActionSchema>;

export const BriefDeliveryChannelSchema = z.enum([
  "web_portal",
  "teams_card",
  "slack_blocks",
]);
export type BriefDeliveryChannel = z.infer<typeof BriefDeliveryChannelSchema>;

export const EvidenceCitationSchema = z.object({
  claim_id: z.string().uuid(),
  source_label: z.string(),
  stakeholder_id: z.string().nullable().default(null),
  authority_weight: z.number().min(0).max(1),
  proposition: z.string(),
  verbatim_quote: z.string(),
  source_ref: z.string(),
});
export type EvidenceCitation = z.infer<typeof EvidenceCitationSchema>;

export const BriefOptionSchema = z.object({
  position_id: z.string(),
  headline: z.string().max(120),
  aggregate_authority_weight: z.number().min(0).max(1),
  advocates: z.array(z.string()),
  citations: z.array(EvidenceCitationSchema).min(1),
  pros: z.array(z.string()).min(1).max(4),
  cons: z.array(z.string()).min(1).max(4),
  estimated_blast_radius: z.enum(["low", "medium", "high"]),
  architectural_implication: z.string().max(320),
});
export type BriefOption = z.infer<typeof BriefOptionSchema>;

export const ImpactedRequirementRefSchema = z.object({
  req_id: z.string(),
  ears_statement: z.string(),
  priority: z.string(),
  status: z.string(),
});
export type ImpactedRequirementRef = z.infer<typeof ImpactedRequirementRefSchema>;

export const CompromiseDraftSchema = z.object({
  proposition: z.string(),
  taxonomy: RequirementTaxonomySchema,
  aspect: z.string(),
  suggested_metric: QuantifiedMetricSchema.nullable().default(null),
  rationale: z.string().max(300),
});
export type CompromiseDraft = z.infer<typeof CompromiseDraftSchema>;

export const DecisionBriefSchema = z.object({
  brief_id: z.string().regex(/^BRIEF-\d{4,}$/),
  conflict_id: z.string(),
  conflict_revision: z.number().int().min(1),
  project_id: z.string(),
  conflict_type: ConflictTypeSchema,
  severity: ConflictSeveritySchema,
  primary_entity_id: z.string(),
  primary_entity_name: z.string(),
  conflict_axis: z.string(),
  executive_summary: z.string().max(450),
  options: z.array(BriefOptionSchema).min(2),
  suggested_compromise: CompromiseDraftSchema.nullable().default(null),
  impacted_requirements: z.array(ImpactedRequirementRefSchema).default([]),
  adjacent_entities: z.array(z.string()).default([]),
  assigned_adjudicator_id: z.string(),
  recommended_adjudicator_role: z.string(),
  sla_due_at: z.string(),
  generated_at: z.string().default(() => utcNow()),
});
export type DecisionBrief = z.infer<typeof DecisionBriefSchema>;

export const HumanAdjudicationCommandSchema = z
  .object({
    brief_id: z.string(),
    conflict_id: z.string(),
    expected_revision: z.number().int().min(1),
    adjudicator_stakeholder_id: z.string(),
    action: AdjudicationActionSchema,
    rationale: z.string().min(15).max(1200),
    winning_position_id: z.string().nullable().default(null),
    compromise_proposition: z.string().nullable().default(null),
    compromise_taxonomy: RequirementTaxonomySchema.nullable().default(null),
    compromise_metric: QuantifiedMetricSchema.nullable().default(null),
    clarification_question: z.string().nullable().default(null),
    clarification_target_roles: z.array(z.string()).default([]),
    parking_lot_target_release: z.string().nullable().default(null),
  })
  .superRefine((data, ctx) => {
    if (data.action === "select_position" && !data.winning_position_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "winning_position_id is required for SELECT_POSITION",
        path: ["winning_position_id"],
      });
    }
    if (data.action === "create_compromise" && !data.compromise_proposition) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "compromise_proposition is required for CREATE_COMPROMISE",
        path: ["compromise_proposition"],
      });
    }
    if (
      data.action === "request_clarification" &&
      (!data.clarification_question || data.clarification_target_roles.length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "clarification_question and clarification_target_roles required",
        path: ["clarification_question"],
      });
    }
  });
export type HumanAdjudicationCommand = z.infer<typeof HumanAdjudicationCommandSchema>;
