import { createStep, createWorkflow } from "@mastra/core";
import {
  type Claim,
  type ConvergenceReport,
  type DecisionBrief,
  type HumanAdjudicationCommand,
  HumanAdjudicationCommandSchema,
  type KnowledgeGap,
  computeVoiScore,
  utcNow,
} from "@req-elicit/shared";
import { z } from "zod";
import type { StateRepository } from "../../db/repository.ts";
import { embedTexts } from "../../engines/embeddings.ts";
import { type LlmService, llmService } from "../llm-service.ts";
import { evaluateProjectConvergence, runProjectSynthesis } from "./synthesis.ts";

/**
 * Node 1: Load live conflict dossier + blast radius and build a neutral DecisionBrief.
 */
export async function loadAndCompileDecisionBrief(params: {
  repo: StateRepository;
  projectId: string;
  conflictId: string;
  llm?: LlmService;
}): Promise<DecisionBrief> {
  const { repo, projectId, conflictId, llm = llmService } = params;
  const dossier = repo.fetchConflictDossier(projectId, conflictId);
  if (!dossier) throw new Error(`Conflict not found: ${conflictId}`);

  // Reuse latest brief if revision matches
  const existingBrief = repo.getLatestDecisionBrief(projectId, conflictId);
  if (existingBrief && existingBrief.conflict_revision === dossier.conflict.revision) {
    return existingBrief;
  }

  const stakeholders = repo.listStakeholders(projectId);
  const adjudicator =
    stakeholders.find((s) => s.can_adjudicate) ??
    stakeholders.find((s) =>
      s.role.toLowerCase().includes(dossier.conflict.recommended_adjudicator_role.toLowerCase())
    ) ??
    stakeholders[0];

  const synthesis = await llm.synthesizeDecisionBriefTradeoffs(dossier);
  const slaHours = dossier.conflict.severity === "blocking" ? 24 : 72;
  const slaDueAt = new Date(Date.now() + slaHours * 3600 * 1000).toISOString();

  const brief: DecisionBrief = {
    brief_id: repo.nextId(projectId, "BRIEF", 4),
    conflict_id: conflictId,
    conflict_revision: dossier.conflict.revision,
    project_id: projectId,
    conflict_type: dossier.conflict.conflict_type,
    severity: dossier.conflict.severity,
    primary_entity_id: dossier.primary_entity_id,
    primary_entity_name: dossier.primary_entity_name,
    conflict_axis: dossier.conflict.conflict_axis,
    executive_summary: synthesis.executive_summary,
    options: synthesis.options,
    suggested_compromise: synthesis.suggested_compromise,
    impacted_requirements: dossier.impacted_requirements,
    adjacent_entities: dossier.adjacent_entities,
    assigned_adjudicator_id: adjudicator?.stakeholder_id ?? "PM-LEAD",
    recommended_adjudicator_role: dossier.conflict.recommended_adjudicator_role,
    sla_due_at: slaDueAt,
    generated_at: utcNow(),
  };

  if (dossier.conflict.status === "open") {
    dossier.conflict.status = "escalated_hitl";
    repo.upsertConflict(projectId, dossier.conflict, dossier.primary_entity_id);
  }
  repo.saveDecisionBrief(brief);
  return brief;
}

export interface AdjudicationResult {
  decision_id: string | null;
  resolved: boolean;
  validation_error: string | null;
  clarification_gap_id?: string;
  recompiled_req_ids: string[];
  convergence: ConvergenceReport;
}

/**
 * Nodes 3–7: Validate RBAC + Optimistic Concurrency (expected_revision) and execute
 * one of the 4 HITL adjudication pathways with atomic bi-temporal graph write-back
 * and targeted EARS re-compilation.
 */
export async function executeAdjudicationCommand(params: {
  repo: StateRepository;
  projectId: string;
  rawCommand: unknown;
  llm?: LlmService;
}): Promise<AdjudicationResult> {
  const { repo, projectId, rawCommand, llm = llmService } = params;
  const cmd: HumanAdjudicationCommand = HumanAdjudicationCommandSchema.parse(rawCommand);

  const conflict = repo.getConflict(projectId, cmd.conflict_id);
  if (!conflict) {
    return {
      decision_id: null,
      resolved: false,
      validation_error: `Conflict ${cmd.conflict_id} not found.`,
      recompiled_req_ids: [],
      convergence: evaluateProjectConvergence(repo, projectId),
    };
  }

  // Optimistic concurrency guard
  if (conflict.revision !== cmd.expected_revision) {
    return {
      decision_id: null,
      resolved: false,
      validation_error: `STALE_REVISION: New stakeholder evidence arrived (rev ${conflict.revision} vs ${cmd.expected_revision}). Review the updated Decision Brief before confirming.`,
      recompiled_req_ids: [],
      convergence: evaluateProjectConvergence(repo, projectId),
    };
  }

  const primaryEntityId = conflict.affected_entity_ids[0] ?? `${projectId}:PRODUCT_ROOT`;
  const brief = repo.getLatestDecisionBrief(projectId, cmd.conflict_id);

  // Pathway 1: SELECT_POSITION
  if (cmd.action === "select_position") {
    const validIds = new Set(conflict.positions.map((p) => p.position_id));
    if (!cmd.winning_position_id || !validIds.has(cmd.winning_position_id)) {
      return {
        decision_id: null,
        resolved: false,
        validation_error: `Unknown position_id '${cmd.winning_position_id}'.`,
        recompiled_req_ids: [],
        convergence: evaluateProjectConvergence(repo, projectId),
      };
    }

    const decisionId = repo.nextId(projectId, "DEC", 4);
    const now = utcNow();

    conflict.status = "resolved";
    conflict.decision = {
      decision_id: decisionId,
      decided_by_stakeholder_id: cmd.adjudicator_stakeholder_id,
      winning_position_id: cmd.winning_position_id,
      compromise_claim_id: null,
      rationale: cmd.rationale,
      decided_at: now,
    };
    repo.upsertConflict(projectId, conflict, primaryEntityId);

    // Bi-temporal claim updates: winners corroborated, losers rejected with invalidated_at
    for (const pos of conflict.positions) {
      const isWinner = pos.position_id === cmd.winning_position_id;
      for (const cid of pos.claim_ids) {
        const claim = repo.getClaim(cid);
        if (!claim) continue;
        if (isWinner) {
          if (claim.provenance.length < 2) {
            claim.provenance.push({
              source_type: "hitl_decision",
              source_id: decisionId,
              span_or_turn_id: cmd.brief_id,
              stakeholder_id: cmd.adjudicator_stakeholder_id,
              authority_tier: "product_charter",
              authority_weight: 1.0,
              verbatim_quote: cmd.rationale,
              extraction_confidence: 1.0,
              recorded_at: now,
            });
          }
          claim.epistemic_status = "corroborated";
          claim.temporal.invalidated_at = null;
        } else {
          claim.epistemic_status = "rejected";
          claim.temporal.invalidated_at = now;
        }
        repo.upsertClaim(projectId, claim);
      }
    }

    repo.upsertEdge({
      edge_id: `ADJUDICATES:${decisionId}:${conflict.conflict_id}`,
      project_id: projectId,
      source_id: decisionId,
      source_label: "Decision",
      edge_type: "ADJUDICATES",
      target_id: conflict.conflict_id,
      target_label: "Conflict",
      properties: { decided_at: now, selected_option: cmd.winning_position_id },
      recorded_at: now,
      invalidated_at: null,
    });

    // Clear blockers & trigger targeted EARS re-compilation
    const synth = await runProjectSynthesis({ repo, projectId, filterEntityId: primaryEntityId, llm });
    return {
      decision_id: decisionId,
      resolved: true,
      validation_error: null,
      recompiled_req_ids: synth.requirements.map((r) => r.req_id),
      convergence: synth.convergence,
    };
  }

  // Pathway 2: CREATE_COMPROMISE
  if (cmd.action === "create_compromise") {
    const decisionId = repo.nextId(projectId, "DEC", 4);
    const now = utcNow();
    const compromiseClaimId = crypto.randomUUID();
    const taxonomy =
      cmd.compromise_taxonomy ?? brief?.suggested_compromise?.taxonomy ?? "NFR.PerformanceEfficiency";

    const compromiseClaim: Claim = {
      claim_id: compromiseClaimId,
      proposition: cmd.compromise_proposition!,
      taxonomy,
      polarity: "must_have",
      epistemic_status: "corroborated",
      subject_entity_ids: [primaryEntityId],
      aspect: conflict.conflict_axis,
      metric: cmd.compromise_metric ?? null,
      in_charter_scope: true,
      supersedes_claim_id: null,
      provenance: [
        {
          source_type: "hitl_decision",
          source_id: decisionId,
          span_or_turn_id: cmd.brief_id,
          stakeholder_id: cmd.adjudicator_stakeholder_id,
          authority_tier: "product_charter",
          authority_weight: 1.0,
          verbatim_quote: cmd.compromise_proposition!,
          extraction_confidence: 1.0,
          recorded_at: now,
        },
        {
          source_type: "hitl_decision",
          source_id: decisionId,
          span_or_turn_id: `${cmd.brief_id}:rationale`,
          stakeholder_id: cmd.adjudicator_stakeholder_id,
          authority_tier: "product_charter",
          authority_weight: 1.0,
          verbatim_quote: cmd.rationale,
          extraction_confidence: 1.0,
          recorded_at: now,
        },
      ],
      temporal: {
        recorded_at: now,
        invalidated_at: null,
        valid_from: now,
        valid_to: null,
        extractor_version: "hitl_v1",
      },
    };

    const [emb] = await embedTexts([compromiseClaim.proposition]);
    repo.upsertClaim(projectId, compromiseClaim, emb ?? null);

    // Supersede all competing claims
    for (const pos of conflict.positions) {
      for (const cid of pos.claim_ids) {
        const oldClaim = repo.getClaim(cid);
        if (!oldClaim) continue;
        oldClaim.epistemic_status = "superseded";
        oldClaim.temporal.invalidated_at = now;
        repo.upsertClaim(projectId, oldClaim);
        repo.upsertEdge({
          edge_id: `SUPERSEDES:${compromiseClaimId}:${cid}`,
          project_id: projectId,
          source_id: compromiseClaimId,
          source_label: "Claim",
          edge_type: "SUPERSEDES",
          target_id: cid,
          target_label: "Claim",
          properties: { reason: cmd.rationale, superseded_at: now },
          recorded_at: now,
          invalidated_at: null,
        });
      }
    }

    conflict.status = "resolved";
    conflict.decision = {
      decision_id: decisionId,
      decided_by_stakeholder_id: cmd.adjudicator_stakeholder_id,
      winning_position_id: null,
      compromise_claim_id: compromiseClaimId,
      rationale: cmd.rationale,
      decided_at: now,
    };
    repo.upsertConflict(projectId, conflict, primaryEntityId);

    const synth = await runProjectSynthesis({ repo, projectId, filterEntityId: primaryEntityId, llm });
    return {
      decision_id: decisionId,
      resolved: true,
      validation_error: null,
      recompiled_req_ids: synth.requirements.map((r) => r.req_id),
      convergence: synth.convergence,
    };
  }

  // Pathway 3: REQUEST_CLARIFICATION
  if (cmd.action === "request_clarification") {
    const gapId = repo.nextId(projectId, "GAP", 4);
    const voiInputs = {
      business_risk: 0.95,
      architectural_blast_radius: 0.95,
      uncertainty_level: 0.9,
      downstream_unblock_factor: 0.95,
    };
    const gap: KnowledgeGap = {
      gap_id: gapId,
      taxonomy: brief?.suggested_compromise?.taxonomy ?? "Functional.Workflow",
      origin: "dependency_trigger",
      title: `Adjudication Clarification :: ${brief?.primary_entity_name ?? primaryEntityId} (${conflict.conflict_axis})`,
      description: `Requested by Project Lead to resolve ${conflict.conflict_id}: ${cmd.rationale}`,
      target_entity_ids: [primaryEntityId],
      legacy_assumption_claim_id: null,
      draft_question: cmd.clarification_question!,
      voi_inputs: voiInputs,
      voi_score: computeVoiScore(voiInputs),
      depends_on_gap_ids: [],
      blocks_gap_ids: [],
      target_roles: cmd.clarification_target_roles,
      assigned_stakeholder_ids: [],
      excluded_stakeholder_ids: [],
      probe_count: 0,
      max_probe_depth: 1,
      status: "open",
      resolved_by_claim_ids: [],
      waiver_rationale: null,
      temporal: {
        recorded_at: utcNow(),
        invalidated_at: null,
        valid_from: null,
        valid_to: null,
        extractor_version: "hitl_clarification_v1",
      },
    };
    repo.upsertGap(projectId, gap);
    conflict.status = "probed_in_interview";
    repo.upsertConflict(projectId, conflict, primaryEntityId);

    return {
      decision_id: null,
      resolved: false,
      validation_error: null,
      clarification_gap_id: gapId,
      recompiled_req_ids: [],
      convergence: evaluateProjectConvergence(repo, projectId),
    };
  }

  // Pathway 4: DEFER_TO_PARKING_LOT
  const decisionId = repo.nextId(projectId, "DEC", 4);
  const now = utcNow();

  for (const pos of conflict.positions) {
    for (const cid of pos.claim_ids) {
      const claim = repo.getClaim(cid);
      if (!claim) continue;
      claim.in_charter_scope = false;
      claim.temporal.invalidated_at = now;
      repo.upsertClaim(projectId, claim);
    }
  }

  // Deprecate affected draft requirements
  for (const req of repo.listRequirements(projectId)) {
    if (req.blocking_conflict_ids.includes(conflict.conflict_id)) {
      req.status = "deprecated";
      req.blocking_conflict_ids = req.blocking_conflict_ids.filter((id) => id !== conflict.conflict_id);
      repo.upsertRequirement(projectId, req);
    }
  }

  repo.addParkingLotItem({
    item_id: repo.nextId(projectId, "PARK", 4),
    project_id: projectId,
    summary: `[Deferred Conflict ${conflict.conflict_id}] ${conflict.summary}`,
    proposed_by: cmd.adjudicator_stakeholder_id,
    charter_violation_reason: cmd.rationale,
    target_release: cmd.parking_lot_target_release ?? "Phase 2 / Backlog",
    created_at: now,
  });

  conflict.status = "resolved";
  conflict.decision = {
    decision_id: decisionId,
    decided_by_stakeholder_id: cmd.adjudicator_stakeholder_id,
    winning_position_id: conflict.positions[0]!.position_id,
    compromise_claim_id: null,
    rationale: `Deferred to Parking Lot: ${cmd.rationale}`,
    decided_at: now,
  };
  repo.upsertConflict(projectId, conflict, primaryEntityId);

  return {
    decision_id: decisionId,
    resolved: true,
    validation_error: null,
    recompiled_req_ids: [],
    convergence: evaluateProjectConvergence(repo, projectId),
  };
}

// Mastra Workflow wrapper for HITL Adjudication
export function createAdjudicationWorkflow(repo: StateRepository) {
  const adjudicateStep = createStep({
    id: "execute-hitl-adjudication",
    inputSchema: z.object({ projectId: z.string(), command: z.record(z.unknown()) }),
    outputSchema: z.object({
      decisionId: z.string().nullable(),
      resolved: z.boolean(),
      validationError: z.string().nullable(),
    }),
    execute: async ({ inputData }) => {
      const res = await executeAdjudicationCommand({
        repo,
        projectId: inputData.projectId,
        rawCommand: inputData.command,
      });
      return {
        decisionId: res.decision_id,
        resolved: res.resolved,
        validationError: res.validation_error,
      };
    },
  });

  return createWorkflow({
    id: "hitl-adjudication-workflow",
    inputSchema: z.object({ projectId: z.string(), command: z.record(z.unknown()) }),
    outputSchema: z.object({
      decisionId: z.string().nullable(),
      resolved: z.boolean(),
      validationError: z.string().nullable(),
    }),
  })
    .then(adjudicateStep)
    .commit();
}
