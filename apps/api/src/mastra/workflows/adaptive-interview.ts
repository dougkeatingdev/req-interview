import { createStep, createWorkflow } from "@mastra/core";
import {
  type ChannelMode,
  type InterviewState,
  type KnowledgeGap,
  type TranscriptTurn,
  type TurnStrategy,
  computeBudgetMetrics,
  utcNow,
} from "@req-elicit/shared";
import { z } from "zod";
import type { StateRepository } from "../../db/repository.ts";
import { type LlmService, llmService } from "../llm-service.ts";

function effectiveProbeCap(state: InterviewState, maxGapProbes: number): number {
  const { phase } = computeBudgetMetrics(state.budget);
  if (phase === "wrap_up") return 0;
  if (phase === "converge") return Math.min(1, maxGapProbes);
  return maxGapProbes;
}

/**
 * Node 2: Deterministic scheduler choosing the highest-VOI eligible gap under current budget.
 */
export function selectNextGap(state: InterviewState): {
  active_gap_id: string | null;
  active_strategy: TurnStrategy;
  pending_conflict_brief: string | null;
  pending_emergent_lead: null;
} {
  const { phase } = computeBudgetMetrics(state.budget);
  if (phase === "wrap_up") {
    return {
      active_gap_id: null,
      active_strategy: state.active_strategy,
      pending_conflict_brief: null,
      pending_emergent_lead: null,
    };
  }

  const minVoi = phase === "converge" ? 0.7 : 0.0;
  const resolvedIds = new Set(
    Object.values(state.agenda)
      .filter((g) => g.status === "resolved" || g.status === "waived_out_of_scope")
      .map((g) => g.gap_id)
  );

  const candidates = Object.values(state.agenda).filter((gap) => {
    if (gap.status !== "open" && gap.status !== "partially_answered" && gap.status !== "scheduled") {
      return false;
    }
    if (gap.excluded_stakeholder_ids.includes(state.stakeholder_id)) return false;
    if ((gap.voi_score ?? 0) < minVoi) return false;
    const hasBlockedDep = gap.depends_on_gap_ids.some(
      (dep) => !resolvedIds.has(dep) && Boolean(state.agenda[dep])
    );
    if (hasBlockedDep) return false;
    return true;
  });

  if (candidates.length === 0) {
    return {
      active_gap_id: null,
      active_strategy: state.active_strategy,
      pending_conflict_brief: null,
      pending_emergent_lead: null,
    };
  }

  const nextGap = candidates.sort((a, b) => (b.voi_score ?? 0) - (a.voi_score ?? 0))[0]!;
  const strategy: TurnStrategy =
    nextGap.legacy_assumption_claim_id !== null ? "confirm_legacy" : "open_gap";

  return {
    active_gap_id: nextGap.gap_id,
    active_strategy: strategy,
    pending_conflict_brief: null,
    pending_emergent_lead: null,
  };
}

/**
 * Starts a new adaptive interview session:
 * hydrate_session -> select_next_gap -> compose_question -> suspend (await_sme_reply).
 */
export async function startInterviewSession(params: {
  repo: StateRepository;
  projectId: string;
  stakeholderId: string;
  channelMode?: ChannelMode;
  maxDurationMinutes?: number;
  maxSmeTurns?: number;
  llm?: LlmService;
}): Promise<InterviewState> {
  const {
    repo,
    projectId,
    stakeholderId,
    channelMode = "live_chat",
    maxDurationMinutes = 25,
    maxSmeTurns = 14,
    llm = llmService,
  } = params;

  const stakeholder = repo.getStakeholder(stakeholderId);
  if (!stakeholder) throw new Error(`Stakeholder not found: ${stakeholderId}`);
  const charter = repo.getActiveScopeCharter(projectId);
  const project = repo.getProject(projectId);

  // Hydrate top-K unblocked KnowledgeGaps for this SME
  let topGaps = repo.fetchTopUnblockedGapsForStakeholder(projectId, stakeholderId, 10);
  // Fallback: if no gaps explicitly matched role, pull top open unblocked gaps
  if (topGaps.length === 0) {
    topGaps = repo
      .listGaps(projectId)
      .filter(
        (g) =>
          (g.status === "open" || g.status === "partially_answered") &&
          !g.excluded_stakeholder_ids.includes(stakeholderId)
      )
      .slice(0, 8);
  }

  const agenda: Record<string, KnowledgeGap> = {};
  const entityIds: string[] = [];
  for (const g of topGaps) {
    agenda[g.gap_id] = structuredClone(g);
    entityIds.push(...g.target_entity_ids);
  }

  const contextClaims = repo.fetchContextClaimBriefs(projectId, entityIds);
  const sessionId = repo.nextId(projectId, "INT", 4);

  let state: InterviewState = {
    session_id: sessionId,
    project_id: projectId,
    stakeholder_id: stakeholder.stakeholder_id,
    stakeholder_name: stakeholder.name,
    stakeholder_role: stakeholder.role,
    charter_summary: charter?.problem_statement ?? project?.product_brief ?? "",
    agenda,
    context_claims: contextClaims,
    active_gap_id: null,
    active_strategy: "open_gap",
    pending_conflict_brief: null,
    pending_emergent_lead: null,
    last_classification: null,
    budget: {
      channel_mode: channelMode,
      started_at: utcNow(),
      max_duration_minutes: maxDurationMinutes,
      max_sme_turns: maxSmeTurns,
      max_emergent_probes_per_session: 2,
      sme_turns_used: 0,
      emergent_probes_used: 0,
      consecutive_fatigue_turns: 0,
    },
    transcript: [],
    buffered_claims: [],
    buffered_leads: [],
    routing_hints: [],
    session_closed: false,
  };

  // Select first gap
  const selection = selectNextGap(state);
  state = { ...state, ...selection };

  if (!state.active_gap_id) {
    return await executeWrapUp(repo, state, llm);
  }

  // Compose first question
  state = await executeComposeQuestion(state, llm);
  repo.saveInterviewSession(state);
  repo.updateProjectStatus(projectId, "eliciting");
  return state;
}

async function executeComposeQuestion(state: InterviewState, llm: LlmService): Promise<InterviewState> {
  const gap = state.active_gap_id ? state.agenda[state.active_gap_id] : null;
  if (!gap) return state;

  const { phase } = computeBudgetMetrics(state.budget);
  const questionText = await llm.composeQuestion({
    stakeholderName: state.stakeholder_name,
    stakeholderRole: state.stakeholder_role,
    charterSummary: state.charter_summary,
    budgetPhase: phase,
    gap,
    strategy: state.active_strategy,
    lastClassification: state.last_classification,
    pendingConflictBrief: state.pending_conflict_brief,
    pendingEmergentLead: state.pending_emergent_lead,
    recentTurns: state.transcript.slice(-6),
  });

  const turn: TranscriptTurn = {
    turn_id: `TURN-${crypto.randomUUID().slice(0, 8)}`,
    turn_index: state.transcript.length + 1,
    speaker: "agent",
    text: questionText,
    target_gap_id: gap.gap_id,
    outcome: null,
    timestamp: utcNow(),
  };

  return {
    ...state,
    transcript: [...state.transcript, turn],
  };
}

async function executeWrapUp(
  repo: StateRepository,
  state: InterviewState,
  llm: LlmService
): Promise<InterviewState> {
  const confirmed = state.buffered_claims.map((c) => c.proposition);
  const parked = state.buffered_leads.filter((l) => !l.in_charter_likely).map((l) => l.entity_name);

  const closingText = await llm.composeWrapUp({
    stakeholderName: state.stakeholder_name,
    confirmedPropositions: confirmed,
    parkedItems: parked,
  });

  const turn: TranscriptTurn = {
    turn_id: `TURN-${crypto.randomUUID().slice(0, 8)}`,
    turn_index: state.transcript.length + 1,
    speaker: "agent",
    text: closingText,
    target_gap_id: null,
    outcome: null,
    timestamp: utcNow(),
  };

  const closedState: InterviewState = {
    ...state,
    active_gap_id: null,
    transcript: [...state.transcript, turn],
    session_closed: true,
  };

  repo.saveInterviewSession(closedState);
  repo.enqueueOutboxEvent(
    closedState.project_id,
    "INTERVIEW_SESSION_COMPLETED",
    {
      project_id: closedState.project_id,
      session_id: closedState.session_id,
      stakeholder_id: closedState.stakeholder_id,
      buffered_claim_count: closedState.buffered_claims.length,
      emergent_leads: closedState.buffered_leads,
      routing_hints: closedState.routing_hints,
      agenda_snapshot: closedState.agenda,
    },
    `${closedState.session_id}:macro_v1`
  );

  return closedState;
}

/**
 * Resumes an active interview session with a stakeholder reply:
 * await_sme_reply(resume) -> classify_turn -> apply_turn_state -> (compose_question | select_next_gap | wrap_up).
 */
export async function submitSmeReply(params: {
  repo: StateRepository;
  sessionId: string;
  text: string;
  llm?: LlmService;
  onOutboxReady?: (projectId: string) => Promise<void>;
}): Promise<InterviewState> {
  const { repo, sessionId, text, llm = llmService, onOutboxReady } = params;
  const loaded = repo.getInterviewSession(sessionId);
  if (!loaded) throw new Error(`Interview session not found: ${sessionId}`);
  if (loaded.session_closed) return loaded;

  let state: InterviewState = structuredClone(loaded);
  const latestAgentTurn = state.transcript[state.transcript.length - 1];

  // Record SME turn
  const smeTurn: TranscriptTurn = {
    turn_id: `TURN-${crypto.randomUUID().slice(0, 8)}`,
    turn_index: state.transcript.length + 1,
    speaker: "stakeholder",
    text: text.trim(),
    target_gap_id: state.active_gap_id,
    outcome: null,
    timestamp: utcNow(),
  };
  state.transcript.push(smeTurn);

  // Record SPOKE and HAS_TURN edges
  repo.upsertEdge({
    edge_id: `HAS_TURN:${state.session_id}:${smeTurn.turn_id}`,
    project_id: state.project_id,
    source_id: state.session_id,
    source_label: "InterviewSession",
    edge_type: "HAS_TURN",
    target_id: smeTurn.turn_id,
    target_label: "InterviewTurn",
    properties: { turn_index: smeTurn.turn_index },
    recorded_at: smeTurn.timestamp,
    invalidated_at: null,
  });
  repo.upsertEdge({
    edge_id: `SPOKE:${state.stakeholder_id}:${smeTurn.turn_id}`,
    project_id: state.project_id,
    source_id: state.stakeholder_id,
    source_label: "Stakeholder",
    edge_type: "SPOKE",
    target_id: smeTurn.turn_id,
    target_label: "InterviewTurn",
    properties: { timestamp: smeTurn.timestamp },
    recorded_at: smeTurn.timestamp,
    invalidated_at: null,
  });

  const activeGap = state.active_gap_id ? state.agenda[state.active_gap_id] : null;
  if (!activeGap) {
    const closed = await executeWrapUp(repo, state, llm);
    if (onOutboxReady) await onOutboxReady(closed.project_id);
    return closed;
  }

  // Node 5: classify_turn (fast structured pass)
  const upcomingSummary = Object.values(state.agenda)
    .filter((g) => g.gap_id !== activeGap.gap_id && g.status === "open")
    .map((g) => ({ gap_id: g.gap_id, title: g.title }));

  const cls = await llm.classifyTurn({
    activeGap,
    latestAgentText: latestAgentTurn?.text ?? activeGap.draft_question,
    latestSmeText: smeTurn.text,
    upcomingGaps: upcomingSummary,
    contextClaims: state.context_claims,
  });

  smeTurn.outcome = cls.primary_outcome;
  state.last_classification = cls;

  // Node 6: apply_turn_state (deterministic reducer)
  state.budget.sme_turns_used += 1;
  if (cls.sme_fatigue_signal === "high") {
    state.budget.consecutive_fatigue_turns += 1;
  } else {
    state.budget.consecutive_fatigue_turns = 0;
  }

  // Close secondary gaps answered incidentally in the same paragraph
  for (const secId of cls.secondary_resolved_gap_ids) {
    if (state.agenda[secId] && state.agenda[secId]!.status !== "resolved") {
      state.agenda[secId]!.status = "resolved";
    }
  }

  const probeCap = effectiveProbeCap(state, activeGap.max_probe_depth);
  const canProbeActive = activeGap.probe_count < probeCap && cls.sme_fatigue_signal !== "high";
  const currentPhase = computeBudgetMetrics(state.budget).phase;

  let nextStrategy: TurnStrategy = state.active_strategy;
  let keepActiveGap = false;
  let pendingConflict: string | null = null;
  let pendingLead = null;

  switch (cls.primary_outcome) {
    case "end_requested":
      state.budget.sme_turns_used = state.budget.max_sme_turns;
      break;
    case "wrong_sme":
      if (!activeGap.excluded_stakeholder_ids.includes(state.stakeholder_id)) {
        activeGap.excluded_stakeholder_ids.push(state.stakeholder_id);
      }
      activeGap.status = "deferred_wrong_sme";
      if (cls.referred_sme_role) {
        state.routing_hints.push({
          gap_id: activeGap.gap_id,
          suggested_role: cls.referred_sme_role,
        });
      }
      break;
    case "contradiction_detected":
      if (canProbeActive && currentPhase !== "wrap_up") {
        activeGap.probe_count += 1;
        nextStrategy = "contradiction_check";
        pendingConflict = cls.conflict_summary;
        keepActiveGap = true;
      } else {
        activeGap.status = "partially_answered";
      }
      break;
    case "ambiguous_or_partial":
      if (canProbeActive) {
        activeGap.probe_count += 1;
        nextStrategy = "precision_probe";
        keepActiveGap = true;
      } else {
        activeGap.status = "partially_answered";
      }
      break;
    case "emergent_scope": {
      if (cls.active_gap_completeness >= 0.75) {
        activeGap.status = "resolved";
      }
      const inScopeLeads = cls.emergent_leads.filter((l) => l.in_charter_likely);
      if (
        inScopeLeads.length > 0 &&
        currentPhase === "explore" &&
        state.budget.emergent_probes_used < state.budget.max_emergent_probes_per_session
      ) {
        state.budget.emergent_probes_used += 1;
        nextStrategy = "emergent_scoping";
        pendingLead = inScopeLeads[0]!;
        keepActiveGap = true;
      }
      break;
    }
    case "off_topic_or_meta":
      if (currentPhase !== "wrap_up") {
        nextStrategy = "meta_recovery";
        keepActiveGap = true;
      }
      break;
    case "resolved":
      activeGap.status = "resolved";
      break;
  }

  state.active_gap_id = keepActiveGap ? activeGap.gap_id : null;
  state.active_strategy = nextStrategy;
  state.pending_conflict_brief = pendingConflict;
  state.pending_emergent_lead = pendingLead;
  state.buffered_claims.push(...cls.candidate_claims);
  state.buffered_leads.push(...cls.emergent_leads);

  // Emit non-blocking INTERVIEW_TURN_RECORDED outbox event
  repo.enqueueOutboxEvent(
    state.project_id,
    "INTERVIEW_TURN_RECORDED",
    {
      project_id: state.project_id,
      session_id: state.session_id,
      stakeholder_id: state.stakeholder_id,
      turn: smeTurn,
      preceding_agent_text: latestAgentTurn?.text ?? "",
      active_gap_id: activeGap.gap_id,
      active_gap_description: activeGap.description,
      active_gap_taxonomy: activeGap.taxonomy,
      classification: cls,
    },
    `${state.session_id}:${smeTurn.turn_id}:v1.2`
  );

  // Route after apply
  const updatedPhase = computeBudgetMetrics(state.budget).phase;
  if (updatedPhase === "wrap_up") {
    const closed = await executeWrapUp(repo, state, llm);
    if (onOutboxReady) await onOutboxReady(closed.project_id);
    return closed;
  }

  if (state.active_gap_id === null) {
    const nextSel = selectNextGap(state);
    state = { ...state, ...nextSel };
    if (!state.active_gap_id) {
      const closed = await executeWrapUp(repo, state, llm);
      if (onOutboxReady) await onOutboxReady(closed.project_id);
      return closed;
    }
  }

  state = await executeComposeQuestion(state, llm);
  repo.saveInterviewSession(state);

  if (onOutboxReady) {
    await onOutboxReady(state.project_id);
  }

  return state;
}

export async function forceEndSession(params: {
  repo: StateRepository;
  sessionId: string;
  llm?: LlmService;
  onOutboxReady?: (projectId: string) => Promise<void>;
}): Promise<InterviewState> {
  const { repo, sessionId, llm = llmService, onOutboxReady } = params;
  const loaded = repo.getInterviewSession(sessionId);
  if (!loaded) throw new Error(`Interview session not found: ${sessionId}`);
  if (loaded.session_closed) return loaded;
  const closed = await executeWrapUp(repo, loaded, llm);
  if (onOutboxReady) await onOutboxReady(closed.project_id);
  return closed;
}

// Mastra Workflow wrapper for Adaptive Interview turn processing
export function createAdaptiveInterviewWorkflow(
  repo: StateRepository,
  onOutboxReady?: (projectId: string) => Promise<void>
) {
  const processTurnStep = createStep({
    id: "process-interview-turn",
    inputSchema: z.object({ sessionId: z.string(), text: z.string() }),
    outputSchema: z.object({
      sessionId: z.string(),
      sessionClosed: z.boolean(),
      activeGapId: z.string().nullable(),
      lastOutcome: z.string().nullable(),
    }),
    execute: async ({ inputData }) => {
      const state = await submitSmeReply({
        repo,
        sessionId: inputData.sessionId,
        text: inputData.text,
        onOutboxReady,
      });
      return {
        sessionId: state.session_id,
        sessionClosed: state.session_closed,
        activeGapId: state.active_gap_id,
        lastOutcome: state.last_classification?.primary_outcome ?? null,
      };
    },
  });

  return createWorkflow({
    id: "adaptive-interview-workflow",
    inputSchema: z.object({ sessionId: z.string(), text: z.string() }),
    outputSchema: z.object({
      sessionId: z.string(),
      sessionClosed: z.boolean(),
      activeGapId: z.string().nullable(),
      lastOutcome: z.string().nullable(),
    }),
  })
    .then(processTurnStep)
    .commit();
}
