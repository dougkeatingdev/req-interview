import { createStep, createWorkflow } from "@mastra/core";
import {
  type ConvergenceReport,
  type EARSRequirement,
  type KnowledgeGap,
  type RequirementStatus,
  computeVoiScore,
  utcNow,
} from "@req-elicit/shared";
import { z } from "zod";
import type { StateRepository, SynthesisClusterInput } from "../../db/repository.ts";
import { evaluateConvergence } from "../../engines/convergence.ts";
import { getApplicableNfrsForCharter } from "../../engines/gap-seeder.ts";
import { type DetailedLintReport, lintRequirement } from "../../engines/linter.ts";
import { type LlmService, llmService } from "../llm-service.ts";

function computeConfidence(req: EARSRequirement, cluster: SynthesisClusterInput): number {
  const cited = cluster.claims.filter((c) => req.source_claim_ids.includes(c.claim_id));
  if (cited.length === 0) return 0;
  const maxAuth = Math.max(...cited.map((c) => c.provenance[0]?.authority_weight ?? 0.5));
  const corroboratedBonus = cited.some((c) => c.epistemic_status === "corroborated") ? 0.12 : 0;
  const conflictPenalty = req.blocking_conflict_ids.length > 0 ? 0.25 : 0;
  return Number(Math.max(0.1, Math.min(0.99, maxAuth + corroboratedBonus - conflictPenalty)).toFixed(3));
}

function deriveStatus(req: EARSRequirement, report: DetailedLintReport): RequirementStatus {
  if (req.blocking_conflict_ids.length > 0) return "contested";
  if (!report.result.passed || req.blocking_gap_ids.length > 0 || req.acceptance_criteria.length === 0) {
    return "draft";
  }
  return "pending_review";
}

export async function compileCluster(params: {
  repo: StateRepository;
  projectId: string;
  cluster: SynthesisClusterInput;
  llm?: LlmService;
  maxRepairAttempts?: number;
}): Promise<{ requirements: EARSRequirement[]; spawnedGaps: KnowledgeGap[] }> {
  const { repo, projectId, cluster, llm = llmService, maxRepairAttempts = 2 } = params;
  const validClaimIds = new Set(cluster.claims.map((c) => c.claim_id));
  const clusterHasMetrics = cluster.claims.some((c) => c.metric !== null);

  let feedback: string | null = null;
  let finalReqs: EARSRequirement[] = [];
  const spawnedGaps: KnowledgeGap[] = [];

  for (let attempt = 0; attempt <= maxRepairAttempts; attempt++) {
    const generated = await llm.synthesizeClusterRequirements({
      cluster,
      nextReqId: (reqType) => repo.nextId(projectId, reqType === "functional" ? "FR" : "NFR", 4),
      nextAcId: () => repo.nextId(projectId, "AC", 4),
      repairFeedback: feedback,
    });

    const repairDiagnostics: string[] = [];
    const processedReqs: EARSRequirement[] = [];

    for (const req of generated) {
      // Guardrail: drop hallucinated claim UUIDs outside this cluster
      req.source_claim_ids = req.source_claim_ids.filter((cid) => validClaimIds.has(cid));
      if (req.source_claim_ids.length === 0) {
        repairDiagnostics.push(`${req.req_id}: Cited no valid source_claim_ids from the input cluster.`);
        continue;
      }

      req.blocking_conflict_ids = [...cluster.blocking_conflict_ids];
      req.blocking_gap_ids = [...cluster.blocking_gap_ids];
      req.confidence = computeConfidence(req, cluster);

      const report = lintRequirement(req, clusterHasMetrics);
      req.lint_result = report.result;
      req.status = deriveStatus(req, report);
      processedReqs.push(req);

      if (report.repairable_errors.length > 0) {
        const errLines = report.repairable_errors
          .map((v) => `${v.rule_id}: ${v.message}`)
          .join("; ");
        repairDiagnostics.push(`${req.req_id} -> ${errLines}`);
      }
    }

    if (repairDiagnostics.length === 0 || attempt === maxRepairAttempts) {
      finalReqs = processedReqs;
      break;
    }
    feedback = repairDiagnostics.join("\n");
  }

  // Feedback Loop: spawn targeted KnowledgeGaps for requirements blocked by missing SME data
  for (const req of finalReqs) {
    const report = lintRequirement(req, clusterHasMetrics);
    if (report.needs_sme_input) {
      const smeMsgs = report.violations
        .filter((v) => v.remediation === "requires_sme_input")
        .map((v) => v.message);

      const gapId = repo.nextId(projectId, "GAP", 4);
      const voiInputs = {
        business_risk: 0.75,
        architectural_blast_radius: 0.8,
        uncertainty_level: 0.85,
        downstream_unblock_factor: 0.6,
      };
      const gap: KnowledgeGap = {
        gap_id: gapId,
        taxonomy: req.taxonomy,
        origin: "dependency_trigger",
        title: `Quantify ${cluster.entity_name} (${req.taxonomy})`,
        description: `Synthesized requirement ${req.req_id} failed testability linting: ${smeMsgs.join("; ")}`,
        target_entity_ids: [cluster.primary_entity_id],
        legacy_assumption_claim_id: null,
        draft_question: `Regarding ${cluster.entity_name}, earlier notes mentioned '${req.ears_statement}'. What concrete numeric threshold or boundary should we use to test this?`,
        voi_inputs: voiInputs,
        voi_score: computeVoiScore(voiInputs),
        depends_on_gap_ids: [],
        blocks_gap_ids: [],
        target_roles: ["Solutions Architect", "Product Owner"],
        assigned_stakeholder_ids: [],
        excluded_stakeholder_ids: [],
        probe_count: 0,
        max_probe_depth: 2,
        status: "open",
        resolved_by_claim_ids: [],
        waiver_rationale: null,
        temporal: {
          recorded_at: utcNow(),
          invalidated_at: null,
          valid_from: null,
          valid_to: null,
          extractor_version: "lint_feedback_v1",
        },
      };
      req.blocking_gap_ids.push(gapId);
      req.status = "draft";
      repo.upsertGap(projectId, gap);
      spawnedGaps.push(gap);
    }

    repo.upsertRequirement(projectId, req);
  }

  return { requirements: finalReqs, spawnedGaps };
}

export async function runProjectSynthesis(params: {
  repo: StateRepository;
  projectId: string;
  filterEntityId?: string;
  llm?: LlmService;
}): Promise<{
  requirements: EARSRequirement[];
  spawnedGaps: KnowledgeGap[];
  convergence: ConvergenceReport;
}> {
  const { repo, projectId, filterEntityId, llm = llmService } = params;
  const clusters = repo.getSynthesisClusters(projectId, filterEntityId);
  const allReqs: EARSRequirement[] = [];
  const allSpawnedGaps: KnowledgeGap[] = [];

  for (const cluster of clusters) {
    const out = await compileCluster({ repo, projectId, cluster, llm });
    allReqs.push(...out.requirements);
    allSpawnedGaps.push(...out.spawnedGaps);
  }

  const convergence = evaluateProjectConvergence(repo, projectId);
  if (convergence.decision === "ready_for_signoff") {
    repo.updateProjectStatus(projectId, "ready_for_signoff");
  } else if (convergence.decision === "hitl_adjudication_required") {
    repo.updateProjectStatus(projectId, "adjudicating");
  }

  return {
    requirements: allReqs,
    spawnedGaps: allSpawnedGaps,
    convergence,
  };
}

export function evaluateProjectConvergence(
  repo: StateRepository,
  projectId: string
): ConvergenceReport {
  const charter = repo.getActiveScopeCharter(projectId);
  const applicableNfrs = charter
    ? getApplicableNfrsForCharter(charter)
    : new Set([
        "NFR.PerformanceEfficiency" as const,
        "NFR.Security" as const,
        "NFR.Reliability" as const,
      ]);
  const graphStats = repo.getConvergenceGraphStats(projectId);
  return evaluateConvergence({
    graphStats,
    applicableNfrs,
  });
}

// Mastra Workflow wrapper for EARS Synthesis & Convergence Evaluation
export function createSynthesisWorkflow(repo: StateRepository) {
  const synthStep = createStep({
    id: "compile-ears-and-evaluate-convergence",
    inputSchema: z.object({ projectId: z.string(), filterEntityId: z.string().optional() }),
    outputSchema: z.object({
      compiledCount: z.number(),
      spawnedGapCount: z.number(),
      decision: z.string(),
    }),
    execute: async ({ inputData }) => {
      const res = await runProjectSynthesis({
        repo,
        projectId: inputData.projectId,
        filterEntityId: inputData.filterEntityId,
      });
      return {
        compiledCount: res.requirements.length,
        spawnedGapCount: res.spawnedGaps.length,
        decision: res.convergence.decision,
      };
    },
  });

  return createWorkflow({
    id: "ears-synthesis-workflow",
    inputSchema: z.object({ projectId: z.string(), filterEntityId: z.string().optional() }),
    outputSchema: z.object({
      compiledCount: z.number(),
      spawnedGapCount: z.number(),
      decision: z.string(),
    }),
  })
    .then(synthStep)
    .commit();
}
