import { z } from "zod";
import {
  BiTemporalMetadataSchema,
  EpistemicStatusSchema,
  ProvenanceRefSchema,
  RequirementTaxonomySchema,
} from "./common.ts";

export const QuantifiedMetricSchema = z
  .object({
    metric_name: z.string().min(1),
    operator: z.enum(["lt", "lte", "gt", "gte", "eq", "between"]),
    value: z.number(),
    upper_value: z.number().nullable().default(null),
    unit: z.string().min(1),
    conditions: z.string().nullable().default(null),
  })
  .superRefine((data, ctx) => {
    if (data.operator === "between" && data.upper_value === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "upper_value is required when operator is 'between'",
        path: ["upper_value"],
      });
    }
    if (data.upper_value !== null && data.upper_value <= data.value) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "upper_value must exceed value",
        path: ["upper_value"],
      });
    }
  });
export type QuantifiedMetric = z.infer<typeof QuantifiedMetricSchema>;

export const ClaimPolaritySchema = z.enum([
  "must_have",
  "must_not",
  "should_have",
  "contextual_fact",
]);
export type ClaimPolarity = z.infer<typeof ClaimPolaritySchema>;

export const ClaimSchema = z
  .object({
    claim_id: z.string().uuid().default(() => crypto.randomUUID()),
    proposition: z.string().min(10),
    taxonomy: RequirementTaxonomySchema,
    polarity: ClaimPolaritySchema,
    epistemic_status: EpistemicStatusSchema.default("unverified_assumption"),
    subject_entity_ids: z.array(z.string()).min(1),
    aspect: z.string().min(1),
    metric: QuantifiedMetricSchema.nullable().default(null),
    in_charter_scope: z.boolean().default(true),
    supersedes_claim_id: z.string().uuid().nullable().default(null),
    provenance: z.array(ProvenanceRefSchema).min(1),
    temporal: BiTemporalMetadataSchema.default(() => ({
      recorded_at: new Date().toISOString(),
      invalidated_at: null,
      valid_from: null,
      valid_to: null,
      extractor_version: "v1.0",
    })),
  })
  .superRefine((data, ctx) => {
    if (data.epistemic_status === "corroborated" && data.provenance.length < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A CORROBORATED claim must cite at least 2 provenance sources",
        path: ["provenance"],
      });
    }
  });
export type Claim = z.infer<typeof ClaimSchema>;
