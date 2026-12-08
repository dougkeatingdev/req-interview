import { z } from "zod";
import { BiTemporalMetadataSchema, RequirementTaxonomySchema } from "./common.ts";

export const EARSPatternSchema = z.enum([
  "ubiquitous",
  "event_driven",
  "state_driven",
  "unwanted_behavior",
  "optional_feature",
  "complex",
]);
export type EARSPattern = z.infer<typeof EARSPatternSchema>;

export const RequirementStatusSchema = z.enum([
  "draft",
  "contested",
  "pending_review",
  "approved",
  "deprecated",
]);
export type RequirementStatus = z.infer<typeof RequirementStatusSchema>;

export const VerificationMethodSchema = z.enum([
  "automated_unit_integration",
  "automated_load_test",
  "security_pen_test",
  "inspection_audit",
  "uat_demonstration",
]);
export type VerificationMethod = z.infer<typeof VerificationMethodSchema>;

export const AmbiguityLintResultSchema = z.object({
  passed: z.boolean(),
  flagged_terms: z.array(z.string()).default([]),
  is_testable: z.boolean(),
  notes: z.string().nullable().default(null),
});
export type AmbiguityLintResult = z.infer<typeof AmbiguityLintResultSchema>;

export const AcceptanceCriterionSchema = z.object({
  ac_id: z.string().regex(/^AC-\d{4,}$/, "ac_id must match AC-0001 format"),
  given_clause: z.string().min(5),
  when_clause: z.string().min(5),
  then_clause: z.string().min(5),
  verification_method: VerificationMethodSchema,
});
export type AcceptanceCriterion = z.infer<typeof AcceptanceCriterionSchema>;

export interface EARSSlots {
  feature_condition?: string | null;
  state_condition?: string | null;
  trigger_condition?: string | null;
  unwanted_condition?: string | null;
  system_name: string;
  system_response: string;
}

export function renderEarsStatement(slots: EARSSlots): string {
  const clauses: string[] = [];
  if (slots.feature_condition?.trim()) {
    clauses.push(`Where ${slots.feature_condition.trim()}`);
  }
  if (slots.state_condition?.trim()) {
    clauses.push(`While ${slots.state_condition.trim()}`);
  }
  if (slots.trigger_condition?.trim()) {
    clauses.push(`When ${slots.trigger_condition.trim()}`);
  }
  if (slots.unwanted_condition?.trim()) {
    clauses.push(`If ${slots.unwanted_condition.trim()}`);
  }

  const responseClean = slots.system_response.trim().replace(/\.+$/, "");
  const core = `the ${slots.system_name.trim()} shall ${responseClean}.`;

  if (clauses.length === 0) {
    return core.charAt(0).toUpperCase() + core.slice(1);
  }
  const prefix = clauses.join(", ");
  const connector =
    slots.unwanted_condition?.trim() && !slots.trigger_condition?.trim() ? ", then " : ", ";
  return `${prefix}${connector}${core}`;
}

export const EARSRequirementSchema = z
  .object({
    req_id: z.string().regex(/^(FR|NFR)-\d{4,}$/, "req_id must match FR-0001 or NFR-0001"),
    req_type: z.enum(["functional", "non_functional"]),
    taxonomy: RequirementTaxonomySchema,
    priority: z.enum(["must", "should", "could", "wont"]),
    status: RequirementStatusSchema.default("draft"),
    ears_pattern: EARSPatternSchema,
    feature_condition: z.string().nullable().default(null),
    state_condition: z.string().nullable().default(null),
    trigger_condition: z.string().nullable().default(null),
    unwanted_condition: z.string().nullable().default(null),
    system_name: z.string().min(2),
    system_response: z.string().min(8),
    ears_statement: z.string().optional(),
    constrained_entity_ids: z.array(z.string()).min(1),
    source_claim_ids: z.array(z.string().uuid()).min(1),
    blocking_conflict_ids: z.array(z.string()).default([]),
    blocking_gap_ids: z.array(z.string()).default([]),
    acceptance_criteria: z.array(AcceptanceCriterionSchema).default([]),
    lint_result: AmbiguityLintResultSchema.nullable().default(null),
    confidence: z.number().min(0).max(1),
    needs_recompile: z.boolean().default(false),
    temporal: BiTemporalMetadataSchema.default(() => ({
      recorded_at: new Date().toISOString(),
      invalidated_at: null,
      valid_from: null,
      valid_to: null,
      extractor_version: "v1.0",
    })),
  })
  .transform((r) => ({
    ...r,
    ears_statement: renderEarsStatement(r),
  }))
  .superRefine((data, ctx) => {
    const hasFeature = Boolean(data.feature_condition?.trim());
    const hasState = Boolean(data.state_condition?.trim());
    const hasTrigger = Boolean(data.trigger_condition?.trim());
    const hasUnwanted = Boolean(data.unwanted_condition?.trim());
    const condCount = [hasFeature, hasState, hasTrigger, hasUnwanted].filter(Boolean).length;

    const patternOk: Record<EARSPattern, boolean> = {
      event_driven: hasTrigger,
      state_driven: hasState,
      unwanted_behavior: hasUnwanted,
      optional_feature: hasFeature,
      ubiquitous: condCount === 0,
      complex: condCount >= 2,
    };

    if (!patternOk[data.ears_pattern]) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Slot configuration does not satisfy EARS pattern '${data.ears_pattern}'`,
        path: ["ears_pattern"],
      });
    }

    if (data.system_response.trim().toLowerCase().startsWith("shall ")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Omit leading 'shall' from system_response; renderer injects it",
        path: ["system_response"],
      });
    }

    const expectedPrefix = data.req_type === "functional" ? "FR-" : "NFR-";
    if (!data.req_id.startsWith(expectedPrefix)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `req_id must start with '${expectedPrefix}' for type '${data.req_type}'`,
        path: ["req_id"],
      });
    }

    if (data.status === "approved") {
      if (data.blocking_conflict_ids.length > 0 || data.blocking_gap_ids.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Cannot approve requirement with unresolved conflicts or gaps",
          path: ["status"],
        });
      }
      if (data.acceptance_criteria.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Approved requirement must include at least one AcceptanceCriterion",
          path: ["acceptance_criteria"],
        });
      }
      if (!data.lint_result || !data.lint_result.passed) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Approved requirement must pass ambiguity linting",
          path: ["lint_result"],
        });
      }
    }
  });
export type EARSRequirement = z.infer<typeof EARSRequirementSchema>;
