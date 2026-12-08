import type {
  Conflict,
  ConvergenceReport,
  CoverageMatrixSlot,
  DecisionBrief,
  EARSRequirement,
  EvaluationScorecard,
  GraphEdge,
  InterviewState,
  KnowledgeGap,
  ParkingLotItem,
  Project,
  ScopeCharter,
  Stakeholder,
} from "@req-elicit/shared";

const BASE = "/api";

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(errBody.error || errBody.validation_error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export interface ProjectSummary {
  project: Project;
  charter: ScopeCharter | null;
  convergence: ConvergenceReport;
  counts: {
    documents: number;
    stakeholders: number;
    entities: number;
    claims: number;
    gaps_open: number;
    gaps_total: number;
    conflicts_open: number;
    requirements: number;
    parking_lot: number;
    sessions: number;
  };
}

export interface SessionWithBudget extends InterviewState {
  budget_metrics: {
    elapsed_minutes: number;
    remaining_ratio: number;
    phase: "explore" | "converge" | "wrap_up";
  };
}

export const api = {
  health: () => req<{ status: string; llm_mode: string; agents: string[]; workflows: string[] }>("/health"),
  listProjects: () => req<{ projects: Project[] }>("/projects"),
  seedDemo: () => req<{ project_id: string; project: Project }>("/projects/seed-demo", { method: "POST" }),
  createProject: (name: string, product_brief: string) =>
    req<{ project: Project }>("/projects", {
      method: "POST",
      body: JSON.stringify({ name, product_brief }),
    }),
  getProject: (id: string) => req<ProjectSummary>(`/projects/${id}`),

  // Stage 0
  runStage0: (id: string) => req(`/projects/${id}/stage0/run`, { method: "POST" }),
  approveStage0: (id: string, body: { explicit_non_goals?: string[]; domain_triggers?: string[] }) =>
    req<{ charter: ScopeCharter }>(`/projects/${id}/stage0/approve`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  listDocuments: (id: string) =>
    req<{
      documents: Array<{
        doc_id: string;
        title: string;
        dominant_relevance_tier: string;
        relevance_score: number;
        ingested_at: string;
      }>;
      spans: Array<{
        span: { span_id: string; doc_id: string; headings: string[]; contains_table: boolean; raw_text: string };
        assessment: { relevance_tier: string; applicability_score: number; temporal_signal: string; rationale: string } | null;
      }>;
    }>(`/projects/${id}/documents`),
  uploadDocument: (id: string, title: string, content: string) =>
    req(`/projects/${id}/documents`, {
      method: "POST",
      body: JSON.stringify({ title, content }),
    }),
  overrideDocTier: (id: string, docId: string, tier: string) =>
    req(`/projects/${id}/documents/${encodeURIComponent(docId)}/tier`, {
      method: "PATCH",
      body: JSON.stringify({ tier }),
    }),

  // Stakeholders & Gaps
  listStakeholders: (id: string) => req<{ stakeholders: Stakeholder[] }>(`/projects/${id}/stakeholders`),
  createStakeholder: (
    id: string,
    body: { name: string; role: string; department: string; channel_preference: string; can_adjudicate: boolean }
  ) =>
    req<{ stakeholder: Stakeholder }>(`/projects/${id}/stakeholders`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getStakeholderAgenda: (id: string, sid: string) =>
    req<{ agenda: KnowledgeGap[] }>(`/projects/${id}/stakeholders/${encodeURIComponent(sid)}/agenda`),
  listGaps: (id: string) => req<{ gaps: KnowledgeGap[] }>(`/projects/${id}/gaps`),
  listCoverage: (id: string) => req<{ slots: CoverageMatrixSlot[] }>(`/projects/${id}/coverage`),
  waiveGap: (id: string, gapId: string, rationale: string) =>
    req<{ gap: KnowledgeGap }>(`/projects/${id}/gaps/${gapId}/waive`, {
      method: "PATCH",
      body: JSON.stringify({ rationale }),
    }),

  // Interviews
  listInterviews: (id: string) => req<{ sessions: SessionWithBudget[] }>(`/projects/${id}/interviews`),
  startInterview: (
    id: string,
    body: { stakeholder_id: string; channel_mode: string; max_duration_minutes?: number; max_sme_turns?: number }
  ) =>
    req<{ session: InterviewState; budget_metrics: SessionWithBudget["budget_metrics"] }>(
      `/projects/${id}/interviews`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  replyInterview: (sessionId: string, text: string) =>
    req<{ session: InterviewState; budget_metrics: SessionWithBudget["budget_metrics"] }>(
      `/interviews/${sessionId}/reply`,
      { method: "POST", body: JSON.stringify({ text }) }
    ),
  endInterview: (sessionId: string) =>
    req<{ session: InterviewState; budget_metrics: SessionWithBudget["budget_metrics"] }>(
      `/interviews/${sessionId}/end`,
      { method: "POST" }
    ),

  // Conflicts & Adjudication
  listConflicts: (id: string) =>
    req<{ conflicts: Conflict[]; briefs: Array<{ conflict_id: string; brief: DecisionBrief | null }> }>(
      `/projects/${id}/conflicts`
    ),
  compileBrief: (id: string, conflictId: string) =>
    req<{ brief: DecisionBrief }>(`/projects/${id}/conflicts/${conflictId}/brief`, { method: "POST" }),
  adjudicateConflict: (id: string, conflictId: string, command: Record<string, unknown>) =>
    req<{ decision_id: string | null; resolved: boolean; validation_error: string | null; recompiled_req_ids: string[] }>(
      `/projects/${id}/conflicts/${conflictId}/adjudicate`,
      { method: "POST", body: JSON.stringify(command) }
    ),
  lintPreview: (proposition: string, taxonomy: string) =>
    req<{
      report: {
        result: { passed: boolean; flagged_terms: string[]; notes: string | null };
        violations: Array<{ rule_id: string; remediation: string; message: string }>;
      };
    }>("/lint/preview", {
      method: "POST",
      body: JSON.stringify({ proposition, taxonomy }),
    }),

  // Requirements, Parking Lot, Graph, RTM
  listRequirements: (id: string) => req<{ requirements: EARSRequirement[] }>(`/projects/${id}/requirements`),
  synthesizeRequirements: (id: string) =>
    req<{ requirements: EARSRequirement[]; spawnedGaps: KnowledgeGap[]; convergence: ConvergenceReport }>(
      `/projects/${id}/requirements/synthesize`,
      { method: "POST" }
    ),
  approveRequirement: (id: string, reqId: string) =>
    req<{ requirement: EARSRequirement }>(`/projects/${id}/requirements/${reqId}/approve`, { method: "PATCH" }),
  listParkingLot: (id: string) => req<{ items: ParkingLotItem[] }>(`/projects/${id}/parking-lot`),
  getGraph: (id: string) =>
    req<{
      nodes: Array<{ id: string; label: string; subgraph: string; title: string; meta: Record<string, unknown> }>;
      edges: GraphEdge[];
    }>(`/projects/${id}/graph`),
  exportRtmText: async (id: string, format: "markdown" | "reqif") => {
    const res = await fetch(`${BASE}/projects/${id}/rtm?format=${format}`);
    if (!res.ok) throw new Error(`Export failed: ${res.status}`);
    return res.text();
  },

  // Eval Harness
  listEvalScenarios: () =>
    req<{
      scenarios: Array<{
        scenario_id: string;
        name: string;
        description: string;
        persona_count: number;
        doc_count: number;
        injected_conflict_count: number;
        gold_req_count: number;
      }>;
    }>("/eval/scenarios"),
  listEvalRuns: () => req<{ runs: Array<{ run_id: string; scorecard: EvaluationScorecard }> }>("/eval/runs"),
  runEval: (scenario_id: string) =>
    req<{ run_id: string; scorecard: EvaluationScorecard }>("/eval/run", {
      method: "POST",
      body: JSON.stringify({ scenario_id }),
    }),
};
