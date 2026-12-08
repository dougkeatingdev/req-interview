import {
  type ChannelMode,
  type DomainTrigger,
  type RequirementTaxonomy,
  computeBudgetMetrics,
  utcNow,
} from "@req-elicit/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import type { StateRepository } from "./db/repository.ts";
import { lintRawProposition, lintRequirement } from "./engines/linter.ts";
import { buildRtmRows, exportRtmMarkdown, exportRtmReqIfXml } from "./engines/rtm-exporter.ts";
import { runBenchmarkScenario } from "./eval/evaluator.ts";
import { BENCHMARK_SCENARIOS } from "./eval/scenarios.ts";
import { isLiveLlmEnabled } from "./mastra/agents.ts";
import { createMastraOrchestrator } from "./mastra/index.ts";
import {
  forceEndSession,
  startInterviewSession,
  submitSmeReply,
} from "./mastra/workflows/adaptive-interview.ts";
import {
  executeAdjudicationCommand,
  loadAndCompileDecisionBrief,
} from "./mastra/workflows/adjudication.ts";
import { drainOutbox } from "./mastra/workflows/async-pipeline.ts";
import { runStage0Pipeline } from "./mastra/workflows/stage0-ingestion.ts";
import {
  evaluateProjectConvergence,
  runProjectSynthesis,
} from "./mastra/workflows/synthesis.ts";
import { seedDemoProject } from "./seed.ts";

export function createApp(repo: StateRepository) {
  const mastra = createMastraOrchestrator(repo);
  const app = new Hono();

  app.use("*", cors());

  app.onError((err, c) => {
    console.error("[API Error]", err);
    return c.json({ error: err.message || "Internal server error" }, 500);
  });

  // --- Health & Orchestrator Metadata ---
  app.get("/api/health", (c) => {
    return c.json({
      status: "ok",
      llm_mode: isLiveLlmEnabled() ? "live" : "deterministic_local",
      agents: Object.keys(mastra.getAgents()),
      workflows: Object.keys(mastra.getWorkflows()),
      timestamp: utcNow(),
    });
  });

  // --- Projects ---
  app.get("/api/projects", (c) => {
    return c.json({ projects: repo.listProjects() });
  });

  app.post("/api/projects/seed-demo", async (c) => {
    const projectId = await seedDemoProject(repo);
    return c.json({ project_id: projectId, project: repo.getProject(projectId) }, 201);
  });

  app.post("/api/projects", async (c) => {
    const body = z
      .object({
        name: z.string().min(2),
        product_brief: z.string().min(20),
      })
      .parse(await c.req.json());

    const projectId = `PRJ-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const now = utcNow();
    const project = repo.createProject({
      project_id: projectId,
      name: body.name,
      product_brief: body.product_brief,
      status: "stage0_draft",
      created_at: now,
      updated_at: now,
    });

    // Seed default Project Lead adjudicator
    repo.upsertStakeholder({
      stakeholder_id: `${projectId}:STK-LEAD`,
      project_id: projectId,
      name: "Project Lead",
      role: "Project Lead",
      department: "Program Management",
      channel_preference: "web",
      domain_authority_map: { "Functional.Workflow": 0.9 },
      timezone: "UTC",
      can_adjudicate: true,
    });

    const stage0 = await runStage0Pipeline({ repo, projectId });
    return c.json({ project, stage0 }, 201);
  });

  app.get("/api/projects/:id", (c) => {
    const projectId = c.req.param("id");
    const project = repo.getProject(projectId);
    if (!project) return c.json({ error: "Project not found" }, 404);
    const charter = repo.getActiveScopeCharter(projectId);
    const convergence = evaluateProjectConvergence(repo, projectId);
    return c.json({
      project,
      charter,
      convergence,
      counts: {
        documents: repo.listDocuments(projectId).length,
        stakeholders: repo.listStakeholders(projectId).length,
        entities: repo.listDomainEntities(projectId).length,
        claims: repo.listClaims(projectId, false).length,
        gaps_open: repo
          .listGaps(projectId)
          .filter((g) => g.status === "open" || g.status === "partially_answered").length,
        gaps_total: repo.listGaps(projectId).length,
        conflicts_open: repo.listConflicts(projectId).filter((k) => k.status !== "resolved").length,
        requirements: repo.listRequirements(projectId).filter((r) => r.status !== "deprecated").length,
        parking_lot: repo.listParkingLotItems(projectId).length,
        sessions: repo.listInterviewSessions(projectId).length,
      },
    });
  });

  app.delete("/api/projects/:id", (c) => {
    repo.deleteProject(c.req.param("id"));
    return c.json({ deleted: true });
  });

  // --- Stage 0 Ingestion & Charter ---
  app.post("/api/projects/:id/stage0/run", async (c) => {
    const projectId = c.req.param("id");
    const result = await runStage0Pipeline({ repo, projectId });
    return c.json(result);
  });

  app.post("/api/projects/:id/stage0/approve", async (c) => {
    const projectId = c.req.param("id");
    const charter = repo.getActiveScopeCharter(projectId);
    if (!charter) return c.json({ error: "Scope Charter not found" }, 404);

    const body = await c.req.json().catch(() => ({}));
    if (Array.isArray(body.explicit_non_goals)) {
      charter.explicit_non_goals = body.explicit_non_goals;
    }
    if (Array.isArray(body.domain_triggers)) {
      charter.domain_triggers = body.domain_triggers as DomainTrigger[];
    }
    charter.approved_by_pm = true;
    repo.upsertScopeCharter(charter);
    repo.updateProjectStatus(projectId, "stage0_approved");
    return c.json({ charter });
  });

  app.get("/api/projects/:id/charter", (c) => {
    return c.json({ charter: repo.getActiveScopeCharter(c.req.param("id")) });
  });

  // --- Background Documents ---
  app.get("/api/projects/:id/documents", (c) => {
    const projectId = c.req.param("id");
    const documents = repo.listDocuments(projectId);
    const spans = repo.listDocumentSpans(projectId);
    return c.json({ documents, spans });
  });

  app.post("/api/projects/:id/documents", async (c) => {
    const projectId = c.req.param("id");
    const body = z
      .object({
        title: z.string().min(2),
        content: z.string().min(10),
        doc_type: z.string().default("markdown"),
      })
      .parse(await c.req.json());

    const docId = `${projectId}:${repo.nextId(projectId, "DOC", 3)}`;
    const doc = repo.upsertDocument({
      doc_id: docId,
      project_id: projectId,
      title: body.title,
      file_hash: crypto.randomUUID(),
      doc_type: body.doc_type,
      dominant_relevance_tier: "tangential",
      relevance_score: 0,
      raw_content: body.content,
      ingested_at: utcNow(),
    });

    const stage0 = await runStage0Pipeline({ repo, projectId });
    return c.json({ document: doc, stage0 }, 201);
  });

  app.patch("/api/projects/:id/documents/:docId/tier", async (c) => {
    const projectId = c.req.param("id");
    const docId = decodeURIComponent(c.req.param("docId"));
    const body = z
      .object({ tier: z.enum(["authoritative", "legacy_reference", "tangential", "out_of_scope"]) })
      .parse(await c.req.json());
    repo.overrideDocumentTier(projectId, docId, body.tier);
    return c.json({ updated: true, doc_id: docId, tier: body.tier });
  });

  // --- Stakeholders ---
  app.get("/api/projects/:id/stakeholders", (c) => {
    return c.json({ stakeholders: repo.listStakeholders(c.req.param("id")) });
  });

  app.post("/api/projects/:id/stakeholders", async (c) => {
    const projectId = c.req.param("id");
    const body = z
      .object({
        name: z.string().min(2),
        role: z.string().min(2),
        department: z.string().default("Engineering"),
        channel_preference: z.enum(["web", "teams", "slack", "voice"]).default("web"),
        domain_authority_map: z.record(z.string(), z.number().min(0).max(1)).default({}),
        can_adjudicate: z.boolean().default(false),
      })
      .parse(await c.req.json());

    const stakeholder = repo.upsertStakeholder({
      stakeholder_id: `${projectId}:${repo.nextId(projectId, "STK", 3)}`,
      project_id: projectId,
      timezone: "UTC",
      ...body,
    });
    return c.json({ stakeholder }, 201);
  });

  app.get("/api/projects/:id/stakeholders/:sid/agenda", (c) => {
    const projectId = c.req.param("id");
    const sid = decodeURIComponent(c.req.param("sid"));
    const agenda = repo.fetchTopUnblockedGapsForStakeholder(projectId, sid, 10);
    return c.json({ agenda });
  });

  // --- Gaps & Coverage Matrix ---
  app.get("/api/projects/:id/gaps", (c) => {
    return c.json({ gaps: repo.listGaps(c.req.param("id")) });
  });

  app.get("/api/projects/:id/coverage", (c) => {
    return c.json({ slots: repo.listCoverageSlots(c.req.param("id")) });
  });

  app.patch("/api/projects/:id/gaps/:gapId/waive", async (c) => {
    const projectId = c.req.param("id");
    const gapId = c.req.param("gapId");
    const body = z.object({ rationale: z.string().min(10) }).parse(await c.req.json());
    const gap = repo.getGap(projectId, gapId);
    if (!gap) return c.json({ error: "Gap not found" }, 404);
    gap.status = "waived_out_of_scope";
    gap.waiver_rationale = body.rationale;
    repo.upsertGap(projectId, gap);
    return c.json({ gap });
  });

  // --- Adaptive Interviews ---
  app.get("/api/projects/:id/interviews", (c) => {
    const sessions = repo.listInterviewSessions(c.req.param("id")).map((s) => ({
      ...s,
      budget_metrics: computeBudgetMetrics(s.budget),
    }));
    return c.json({ sessions });
  });

  app.post("/api/projects/:id/interviews", async (c) => {
    const projectId = c.req.param("id");
    const body = z
      .object({
        stakeholder_id: z.string().min(1),
        channel_mode: z.enum(["live_chat", "live_voice", "async_thread"]).default("live_chat"),
        max_duration_minutes: z.number().int().min(5).max(90).default(25),
        max_sme_turns: z.number().int().min(4).max(40).default(14),
      })
      .parse(await c.req.json());

    const state = await startInterviewSession({
      repo,
      projectId,
      stakeholderId: body.stakeholder_id,
      channelMode: body.channel_mode as ChannelMode,
      maxDurationMinutes: body.max_duration_minutes,
      maxSmeTurns: body.max_sme_turns,
    });
    return c.json({ session: state, budget_metrics: computeBudgetMetrics(state.budget) }, 201);
  });

  app.get("/api/interviews/:sessionId", (c) => {
    const state = repo.getInterviewSession(c.req.param("sessionId"));
    if (!state) return c.json({ error: "Session not found" }, 404);
    return c.json({ session: state, budget_metrics: computeBudgetMetrics(state.budget) });
  });

  app.post("/api/interviews/:sessionId/reply", async (c) => {
    const sessionId = c.req.param("sessionId");
    const body = z.object({ text: z.string().min(1) }).parse(await c.req.json());
    const state = await submitSmeReply({
      repo,
      sessionId,
      text: body.text,
      onOutboxReady: async (projectId) => {
        await drainOutbox(repo, projectId);
      },
    });
    return c.json({ session: state, budget_metrics: computeBudgetMetrics(state.budget) });
  });

  app.post("/api/interviews/:sessionId/end", async (c) => {
    const sessionId = c.req.param("sessionId");
    const state = await forceEndSession({
      repo,
      sessionId,
      onOutboxReady: async (projectId) => {
        await drainOutbox(repo, projectId);
      },
    });
    return c.json({ session: state, budget_metrics: computeBudgetMetrics(state.budget) });
  });

  // --- Knowledge Graph & Claims ---
  app.get("/api/projects/:id/claims", (c) => {
    return c.json({ claims: repo.listClaims(c.req.param("id"), true) });
  });

  app.get("/api/projects/:id/graph", (c) => {
    const projectId = c.req.param("id");
    const charter = repo.getActiveScopeCharter(projectId);
    const docs = repo.listDocuments(projectId);
    const stakeholders = repo.listStakeholders(projectId);
    const sessions = repo.listInterviewSessions(projectId);
    const entities = repo.listDomainEntities(projectId);
    const claims = repo.listClaims(projectId, true);
    const gaps = repo.listGaps(projectId);
    const conflicts = repo.listConflicts(projectId);
    const requirements = repo.listRequirements(projectId);
    const parkingLot = repo.listParkingLotItems(projectId);
    const edges = repo.listEdges(projectId);

    const nodes = [
      ...(charter
        ? [
            {
              id: charter.charter_id,
              label: "ScopeCharter",
              subgraph: "Domain",
              title: charter.product_name,
              meta: { version: charter.version, approved: charter.approved_by_pm },
            },
          ]
        : []),
      ...docs.map((d) => ({
        id: d.doc_id,
        label: "Document",
        subgraph: "Evidence",
        title: d.title,
        meta: { tier: d.dominant_relevance_tier, score: d.relevance_score },
      })),
      ...stakeholders.map((s) => ({
        id: s.stakeholder_id,
        label: "Stakeholder",
        subgraph: "Evidence",
        title: `${s.name} (${s.role})`,
        meta: { department: s.department, can_adjudicate: s.can_adjudicate },
      })),
      ...sessions.map((s) => ({
        id: s.session_id,
        label: "InterviewSession",
        subgraph: "Evidence",
        title: `Interview: ${s.stakeholder_name}`,
        meta: { turns: s.budget.sme_turns_used, closed: s.session_closed },
      })),
      ...entities.map((e) => ({
        id: e.entity_id,
        label: e.label,
        subgraph: "Domain",
        title: e.canonical_name,
        meta: { criticality: e.criticality, verified: e.is_verified },
      })),
      ...claims.map((cl) => ({
        id: cl.claim_id,
        label: "Claim",
        subgraph: "Epistemic",
        title: cl.proposition.slice(0, 70),
        meta: { status: cl.epistemic_status, taxonomy: cl.taxonomy, aspect: cl.aspect, invalidated: Boolean(cl.temporal.invalidated_at) },
      })),
      ...gaps.map((g) => ({
        id: g.gap_id,
        label: "KnowledgeGap",
        subgraph: "Epistemic",
        title: g.title,
        meta: { status: g.status, voi_score: g.voi_score, origin: g.origin },
      })),
      ...conflicts.map((k) => ({
        id: k.conflict_id,
        label: "Conflict",
        subgraph: "Epistemic",
        title: `${k.conflict_axis} (${k.severity})`,
        meta: { status: k.status, type: k.conflict_type, revision: k.revision },
      })),
      ...requirements.map((r) => ({
        id: r.req_id,
        label: "Requirement",
        subgraph: "Specification",
        title: `${r.req_id}: ${(r.ears_statement ?? "").slice(0, 60)}`,
        meta: { status: r.status, pattern: r.ears_pattern, lint_passed: r.lint_result?.passed },
      })),
      ...parkingLot.map((p) => ({
        id: p.item_id,
        label: "ParkingLotItem",
        subgraph: "Specification",
        title: p.summary,
        meta: { target_release: p.target_release },
      })),
    ];

    return c.json({ nodes, edges });
  });

  // --- Conflicts & HITL Adjudication ---
  app.get("/api/projects/:id/conflicts", (c) => {
    const projectId = c.req.param("id");
    const conflicts = repo.listConflicts(projectId);
    const briefs = conflicts.map((k) => ({
      conflict_id: k.conflict_id,
      brief: repo.getLatestDecisionBrief(projectId, k.conflict_id),
    }));
    return c.json({ conflicts, briefs });
  });

  app.post("/api/projects/:id/conflicts/:conflictId/brief", async (c) => {
    const projectId = c.req.param("id");
    const conflictId = c.req.param("conflictId");
    const brief = await loadAndCompileDecisionBrief({ repo, projectId, conflictId });
    return c.json({ brief });
  });

  app.post("/api/projects/:id/conflicts/:conflictId/adjudicate", async (c) => {
    const projectId = c.req.param("id");
    const body = await c.req.json();
    const result = await executeAdjudicationCommand({
      repo,
      projectId,
      rawCommand: body,
    });
    if (result.validation_error) {
      return c.json(result, 409);
    }
    return c.json(result);
  });

  app.post("/api/lint/preview", async (c) => {
    const body = z
      .object({
        proposition: z.string(),
        taxonomy: z.string().default("NFR.PerformanceEfficiency"),
      })
      .parse(await c.req.json());
    const report = lintRawProposition(body.proposition, body.taxonomy as RequirementTaxonomy);
    return c.json({ report });
  });

  // --- Requirements, Parking Lot, Convergence & RTM ---
  app.get("/api/projects/:id/requirements", (c) => {
    return c.json({ requirements: repo.listRequirements(c.req.param("id")) });
  });

  app.post("/api/projects/:id/requirements/synthesize", async (c) => {
    const projectId = c.req.param("id");
    const result = await runProjectSynthesis({ repo, projectId });
    return c.json(result);
  });

  app.patch("/api/projects/:id/requirements/:reqId/approve", (c) => {
    const projectId = c.req.param("id");
    const reqId = c.req.param("reqId");
    const req = repo.getRequirement(projectId, reqId);
    if (!req) return c.json({ error: "Requirement not found" }, 404);

    // Enforce Approval Quality Gate from schema
    if (req.blocking_conflict_ids.length > 0 || req.blocking_gap_ids.length > 0) {
      return c.json({ error: "Cannot approve requirement with unresolved conflicts or gaps" }, 400);
    }
    if (req.acceptance_criteria.length === 0) {
      return c.json({ error: "Approved requirement must include at least one AcceptanceCriterion" }, 400);
    }
    const report = lintRequirement(req, true);
    if (!report.result.passed) {
      return c.json({ error: "Approved requirement must pass ISO 29148 ambiguity linting", report }, 400);
    }

    req.lint_result = report.result;
    req.status = "approved";
    repo.upsertRequirement(projectId, req);
    return c.json({ requirement: req });
  });

  app.get("/api/projects/:id/parking-lot", (c) => {
    return c.json({ items: repo.listParkingLotItems(c.req.param("id")) });
  });

  app.get("/api/projects/:id/convergence", (c) => {
    const projectId = c.req.param("id");
    const report = evaluateProjectConvergence(repo, projectId);
    return c.json({ report });
  });

  app.get("/api/projects/:id/rtm", (c) => {
    const projectId = c.req.param("id");
    const format = (c.req.query("format") ?? "json").toLowerCase();
    if (format === "markdown" || format === "md") {
      return c.text(exportRtmMarkdown(repo, projectId), 200, {
        "Content-Type": "text/markdown; charset=utf-8",
      });
    }
    if (format === "reqif" || format === "xml") {
      return c.text(exportRtmReqIfXml(repo, projectId), 200, {
        "Content-Type": "application/xml; charset=utf-8",
      });
    }
    return c.json({ rows: buildRtmRows(repo, projectId) });
  });

  // --- Simulated SME Evaluation Harness ---
  app.get("/api/eval/scenarios", (c) => {
    return c.json({
      scenarios: BENCHMARK_SCENARIOS.map((s) => ({
        scenario_id: s.scenario_id,
        name: s.name,
        description: s.description,
        persona_count: s.personas.length,
        doc_count: s.background_docs.length,
        injected_conflict_count: s.injected_conflicts.length,
        gold_req_count: s.gold_requirements.length,
      })),
    });
  });

  app.get("/api/eval/runs", (c) => {
    return c.json({ runs: repo.listEvalRuns() });
  });

  app.post("/api/eval/run", async (c) => {
    const body = z.object({ scenario_id: z.string() }).parse(await c.req.json());
    const scenario = BENCHMARK_SCENARIOS.find((s) => s.scenario_id === body.scenario_id);
    if (!scenario) return c.json({ error: "Scenario not found" }, 404);

    const scorecard = await runBenchmarkScenario(scenario);
    const runId = `EVAL-${crypto.randomUUID().slice(0, 8)}`;
    repo.saveEvalRun(runId, scorecard);
    return c.json({ run_id: runId, scorecard }, 201);
  });

  return app;
}
