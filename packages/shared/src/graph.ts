import { z } from "zod";
import { RequirementTaxonomySchema, utcNow } from "./common.ts";

export const SubGraphSchema = z.enum(["Evidence", "Domain", "Epistemic", "Specification"]);
export type SubGraph = z.infer<typeof SubGraphSchema>;

export const DomainEntityTypeSchema = z.enum([
  "Actor",
  "Capability",
  "ExternalSystem",
  "DataEntity",
  "Policy",
]);
export type DomainEntityType = z.infer<typeof DomainEntityTypeSchema>;

export const GraphNodeLabelSchema = z.enum([
  // Evidence
  "Document",
  "DocumentSpan",
  "Stakeholder",
  "InterviewSession",
  "InterviewTurn",
  // Domain
  "ScopeCharter",
  "Actor",
  "Capability",
  "ExternalSystem",
  "DataEntity",
  "Policy",
  // Epistemic
  "Claim",
  "KnowledgeGap",
  "Conflict",
  "Decision",
  // Specification
  "Requirement",
  "AcceptanceCriterion",
  "ParkingLotItem",
]);
export type GraphNodeLabel = z.infer<typeof GraphNodeLabelSchema>;

export const GraphEdgeTypeSchema = z.enum([
  "CONTAINS_SPAN",
  "HAS_TURN",
  "PARTICIPATED_IN",
  "SPOKE",
  "PERFORMS",
  "INTEGRATES_WITH",
  "READS",
  "WRITES",
  "GOVERNS",
  "ABOUT",
  "DERIVED_FROM",
  "CORROBORATES",
  "CONTRADICTS",
  "SUPERSEDES",
  "REFINES",
  "TARGETS",
  "DEPENDS_ON",
  "ASSIGNED_TO",
  "RESOLVED_BY",
  "INVOLVES",
  "ADJUDICATES",
  "MADE_BY",
  "SYNTHESIZED_FROM",
  "CONSTRAINS",
  "VERIFIED_BY",
  "BLOCKED_BY",
]);
export type GraphEdgeType = z.infer<typeof GraphEdgeTypeSchema>;

export const StakeholderSchema = z.object({
  stakeholder_id: z.string().min(1),
  project_id: z.string().min(1),
  name: z.string().min(2),
  role: z.string().min(2),
  department: z.string().default("Engineering"),
  channel_preference: z.enum(["web", "teams", "slack", "voice"]).default("web"),
  domain_authority_map: z.record(z.string(), z.number().min(0).max(1)).default({}),
  timezone: z.string().default("UTC"),
  can_adjudicate: z.boolean().default(false),
});
export type Stakeholder = z.infer<typeof StakeholderSchema>;

export const DomainEntitySchema = z.object({
  entity_id: z.string().min(1),
  project_id: z.string().min(1),
  label: DomainEntityTypeSchema,
  canonical_name: z.string().min(2),
  aliases: z.array(z.string()).default([]),
  summary: z.string().default(""),
  criticality: z.enum(["core", "supporting", "out_of_scope"]).default("core"),
  is_verified: z.boolean().default(false),
  properties: z.record(z.unknown()).default({}),
});
export type DomainEntity = z.infer<typeof DomainEntitySchema>;

export const ParkingLotItemSchema = z.object({
  item_id: z.string().min(1),
  project_id: z.string().min(1),
  summary: z.string().min(5),
  proposed_by: z.string(),
  charter_violation_reason: z.string(),
  target_release: z.string().default("Phase 2 / Backlog"),
  created_at: z.string().default(() => utcNow()),
});
export type ParkingLotItem = z.infer<typeof ParkingLotItemSchema>;

export const GraphEdgeSchema = z.object({
  edge_id: z.string(),
  project_id: z.string(),
  source_id: z.string(),
  source_label: GraphNodeLabelSchema,
  edge_type: GraphEdgeTypeSchema,
  target_id: z.string(),
  target_label: GraphNodeLabelSchema,
  properties: z.record(z.unknown()).default({}),
  recorded_at: z.string().default(() => utcNow()),
  invalidated_at: z.string().nullable().default(null),
});
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

export const ConvergenceDecisionSchema = z.enum([
  "ready_for_signoff",
  "hitl_adjudication_required",
  "continue_elicitation",
  "diminishing_returns_review",
]);
export type ConvergenceDecision = z.infer<typeof ConvergenceDecisionSchema>;

export const GateCheckSchema = z.object({
  gate_id: z.string(),
  passed: z.boolean(),
  observed: z.number(),
  threshold: z.number(),
  detail: z.string(),
});
export type GateCheck = z.infer<typeof GateCheckSchema>;

export const ConvergenceReportSchema = z.object({
  decision: ConvergenceDecisionSchema,
  gates: z.array(GateCheckSchema),
  missing_nfr_taxonomies: z.array(RequirementTaxonomySchema).default([]),
  recommended_actions: z.array(z.string()).default([]),
});
export type ConvergenceReport = z.infer<typeof ConvergenceReportSchema>;

export const ProjectSchema = z.object({
  project_id: z.string(),
  name: z.string(),
  product_brief: z.string(),
  status: z.enum(["stage0_draft", "stage0_approved", "eliciting", "adjudicating", "ready_for_signoff"]).default("stage0_draft"),
  created_at: z.string().default(() => utcNow()),
  updated_at: z.string().default(() => utcNow()),
});
export type Project = z.infer<typeof ProjectSchema>;
