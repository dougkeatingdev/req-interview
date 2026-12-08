import { z } from "zod";
import { QuantifiedMetricSchema } from "./claim.ts";
import { RequirementTaxonomySchema, utcNow } from "./common.ts";
import { KnowledgeGapSchema } from "./gap.ts";

export const ChannelModeSchema = z.enum(["live_chat", "live_voice", "async_thread"]);
export type ChannelMode = z.infer<typeof ChannelModeSchema>;

export const BudgetPhaseSchema = z.enum(["explore", "converge", "wrap_up"]);
export type BudgetPhase = z.infer<typeof BudgetPhaseSchema>;

export const TurnOutcomeSchema = z.enum([
  "resolved",
  "ambiguous_or_partial",
  "emergent_scope",
  "wrong_sme",
  "contradiction_detected",
  "off_topic_or_meta",
  "end_requested",
]);
export type TurnOutcome = z.infer<typeof TurnOutcomeSchema>;

export const TurnStrategySchema = z.enum([
  "confirm_legacy",
  "open_gap",
  "precision_probe",
  "contradiction_check",
  "emergent_scoping",
  "meta_recovery",
]);
export type TurnStrategy = z.infer<typeof TurnStrategySchema>;

export const ContextClaimBriefSchema = z.object({
  claim_id: z.string().uuid(),
  entity_names: z.array(z.string()),
  aspect: z.string(),
  proposition: z.string(),
  source_label: z.string(),
  authority_weight: z.number().min(0).max(1),
});
export type ContextClaimBrief = z.infer<typeof ContextClaimBriefSchema>;

export const CandidateClaimDraftSchema = z.object({
  draft_id: z.string().uuid().default(() => crypto.randomUUID()),
  target_gap_id: z.string().nullable().default(null),
  proposition: z.string().min(8),
  taxonomy: RequirementTaxonomySchema,
  metric: QuantifiedMetricSchema.nullable().default(null),
  verbatim_excerpt: z.string(),
  confidence: z.number().min(0).max(1),
});
export type CandidateClaimDraft = z.infer<typeof CandidateClaimDraftSchema>;

export const EmergentLeadSchema = z.object({
  entity_name: z.string(),
  entity_type: z.enum(["Actor", "Capability", "ExternalSystem", "DataEntity", "Policy"]),
  summary: z.string(),
  in_charter_likely: z.boolean(),
  suggested_follow_up: z.string(),
});
export type EmergentLead = z.infer<typeof EmergentLeadSchema>;

export const TurnClassificationSchema = z.object({
  primary_outcome: TurnOutcomeSchema,
  reasoning: z.string().max(300),
  active_gap_completeness: z.number().min(0).max(1),
  secondary_resolved_gap_ids: z.array(z.string()).default([]),
  ambiguous_terms: z.array(z.string()).default([]),
  missing_dimensions: z.array(z.string()).default([]),
  suggested_probe_focus: z.string().nullable().default(null),
  conflicting_claim_id: z.string().uuid().nullable().default(null),
  conflict_summary: z.string().nullable().default(null),
  referred_sme_role: z.string().nullable().default(null),
  candidate_claims: z.array(CandidateClaimDraftSchema).default([]),
  emergent_leads: z.array(EmergentLeadSchema).default([]),
  sme_fatigue_signal: z.enum(["none", "mild", "high"]).default("none"),
});
export type TurnClassification = z.infer<typeof TurnClassificationSchema>;

export const SessionBudgetSchema = z.object({
  channel_mode: ChannelModeSchema,
  started_at: z.string().default(() => utcNow()),
  max_duration_minutes: z.number().int().min(5).max(90).default(25),
  max_sme_turns: z.number().int().min(4).max(40).default(14),
  max_emergent_probes_per_session: z.number().int().min(0).max(5).default(2),
  sme_turns_used: z.number().int().min(0).default(0),
  emergent_probes_used: z.number().int().min(0).default(0),
  consecutive_fatigue_turns: z.number().int().min(0).default(0),
});
export type SessionBudget = z.infer<typeof SessionBudgetSchema>;

export function computeBudgetMetrics(budget: SessionBudget, nowMs = Date.now()): {
  elapsed_minutes: number;
  remaining_ratio: number;
  phase: BudgetPhase;
} {
  const startedMs = new Date(budget.started_at).getTime();
  const elapsedMinutes = Math.max(0, Number(((nowMs - startedMs) / 60000).toFixed(2)));
  const turnRemaining = Math.max(0, 1 - budget.sme_turns_used / budget.max_sme_turns);

  let remainingRatio: number;
  if (budget.channel_mode === "async_thread") {
    remainingRatio = Number(turnRemaining.toFixed(3));
  } else {
    const timeRemaining = Math.max(0, 1 - elapsedMinutes / budget.max_duration_minutes);
    remainingRatio = Number(Math.min(turnRemaining, timeRemaining).toFixed(3));
  }

  let phase: BudgetPhase = "explore";
  if (
    budget.sme_turns_used >= budget.max_sme_turns - 1 ||
    budget.consecutive_fatigue_turns >= 2 ||
    remainingRatio <= 0.15
  ) {
    phase = "wrap_up";
  } else if (remainingRatio <= 0.35) {
    phase = "converge";
  }

  return {
    elapsed_minutes: elapsedMinutes,
    remaining_ratio: remainingRatio,
    phase,
  };
}

export const TranscriptTurnSchema = z.object({
  turn_id: z.string(),
  turn_index: z.number().int().min(1),
  speaker: z.enum(["agent", "stakeholder"]),
  text: z.string(),
  target_gap_id: z.string().nullable().default(null),
  outcome: TurnOutcomeSchema.nullable().default(null),
  timestamp: z.string().default(() => utcNow()),
});
export type TranscriptTurn = z.infer<typeof TranscriptTurnSchema>;

export const RoutingHintSchema = z.object({
  gap_id: z.string(),
  suggested_role: z.string(),
});
export type RoutingHint = z.infer<typeof RoutingHintSchema>;

export const InterviewStateSchema = z.object({
  session_id: z.string(),
  project_id: z.string(),
  stakeholder_id: z.string(),
  stakeholder_name: z.string(),
  stakeholder_role: z.string(),
  charter_summary: z.string(),
  agenda: z.record(z.string(), KnowledgeGapSchema),
  context_claims: z.array(ContextClaimBriefSchema).default([]),
  active_gap_id: z.string().nullable().default(null),
  active_strategy: TurnStrategySchema.default("open_gap"),
  pending_conflict_brief: z.string().nullable().default(null),
  pending_emergent_lead: EmergentLeadSchema.nullable().default(null),
  last_classification: TurnClassificationSchema.nullable().default(null),
  budget: SessionBudgetSchema,
  transcript: z.array(TranscriptTurnSchema).default([]),
  buffered_claims: z.array(CandidateClaimDraftSchema).default([]),
  buffered_leads: z.array(EmergentLeadSchema).default([]),
  routing_hints: z.array(RoutingHintSchema).default([]),
  session_closed: z.boolean().default(false),
});
export type InterviewState = z.infer<typeof InterviewStateSchema>;
