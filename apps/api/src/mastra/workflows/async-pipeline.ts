import { createHash } from "node:crypto";
import {
  type Claim,
  type Conflict,
  type DomainEntity,
  type EmergentLead,
  type KnowledgeGap,
  type RequirementTaxonomy,
  computeVoiScore,
  utcNow,
} from "@req-elicit/shared";
import { type OutboxEvent, type StateRepository, cosineSimilarity } from "../../db/repository.ts";
import { embedTexts } from "../../engines/embeddings.ts";
import { compareMetrics } from "../../engines/numeric-solver.ts";
import { type LlmService, type PairAdjudication, llmService } from "../llm-service.ts";

function normalizeWs(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Deterministic anti-hallucination gate: requires extracted quote to match SME utterance.
 */
export function verifyVerbatimGrounding(quote: string, utterance: string): boolean {
  return normalizeWs(utterance).includes(normalizeWs(quote));
}

export function deterministicClaimUuid(
  sessionId: string,
  turnId: string,
  proposition: string,
  aspect: string
): string {
  const hex = createHash("sha256")
    .update(`${sessionId}:${turnId}:${aspect}:${normalizeWs(proposition)}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * 3-Tier Entity Resolution Cascade:
 * 1. Exact / Alias lookup
 * 2. Vector similarity >= 0.82
 * 3. Propose Unverified Domain Node (is_verified = false)
 */
async function resolveOrProposeEntities(
  repo: StateRepository,
  projectId: string,
  mentions: string[]
): Promise<string[]> {
  const existing = repo.listDomainEntities(projectId);
  const resolved: string[] = [];

  for (const mention of mentions) {
    const norm = mention.toLowerCase().trim();
    // Tier 1: Exact / Alias lookup
    const exact = existing.find(
      (e) =>
        e.canonical_name.toLowerCase() === norm ||
        e.aliases.some((a) => a.toLowerCase() === norm)
    );
    if (exact) {
      resolved.push(exact.entity_id);
      continue;
    }

    // Tier 2: Vector similarity
    const [mEmb] = await embedTexts([mention]);
    let bestEntity: DomainEntity | null = null;
    let bestSim = 0;
    for (const e of existing) {
      if (!e.embedding || !mEmb) continue;
      const sim = cosineSimilarity(mEmb, e.embedding);
      if (sim > bestSim) {
        bestSim = sim;
        bestEntity = e;
      }
    }
    if (bestEntity && bestSim >= 0.82) {
      resolved.push(bestEntity.entity_id);
      continue;
    }

    // Tier 3: Propose Unverified Node
    const newId = `${projectId}:ENT-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const proposed: DomainEntity = {
      entity_id: newId,
      project_id: projectId,
      label: "Capability",
      canonical_name: mention,
      aliases: [norm],
      summary: `Emergent entity proposed during stakeholder interview.`,
      criticality: "supporting",
      is_verified: false,
      properties: {},
    };
    repo.upsertDomainEntity(proposed, mEmb ?? null);
    existing.push({ ...proposed, embedding: mEmb });
    resolved.push(newId);
  }

  return [...new Set(resolved)];
}

/**
 * Stage 2.2 + 2.3 Two-Stage Pair Adjudicator with deterministic short-circuits.
 */
export async function adjudicateClaimPair(params: {
  newClaim: Claim;
  existingClaim: Claim;
  llm: LlmService;
}): Promise<PairAdjudication> {
  const { newClaim, existingClaim, llm } = params;
  const newSme = newClaim.provenance[0]?.stakeholder_id ?? null;
  const existingSmes = new Set(
    existingClaim.provenance.map((p) => p.stakeholder_id).filter((id): id is string => Boolean(id))
  );
  const existingTier = existingClaim.provenance[0]?.authority_tier;
  const newAuthWeight = newClaim.provenance[0]?.authority_weight ?? 0.7;

  // Fast Path 1: Deterministic numeric check
  let numericRel = null;
  if (newClaim.metric && existingClaim.metric) {
    numericRel = compareMetrics(newClaim.metric, existingClaim.metric);

    if (numericRel === "equivalent") {
      return {
        verdict: "corroborates",
        conflict_type: null,
        severity: null,
        conflict_axis: newClaim.aspect,
        summary: "Both sources specify mathematically equivalent metric thresholds.",
        architectural_impact: "No design impact; increases requirement confidence.",
        recommended_adjudicator_role: "Project Lead",
        confidence: 0.98,
      };
    }

    if (numericRel === "disjoint_conflict") {
      // Same SME revised their own number -> supersede
      if (newSme && existingSmes.size === 1 && existingSmes.has(newSme)) {
        return {
          verdict: "supersedes",
          conflict_type: null,
          severity: null,
          conflict_axis: newClaim.aspect,
          summary: "Stakeholder updated their own prior numeric constraint.",
          architectural_impact: "Replaces prior threshold with newer SME statement.",
          recommended_adjudicator_role: "Project Lead",
          confidence: 0.97,
        };
      }
      // Authoritative SME overrides legacy reference doc -> supersede
      if (existingTier === "legacy_reference" && newAuthWeight >= 0.7) {
        return {
          verdict: "supersedes",
          conflict_type: null,
          severity: null,
          conflict_axis: newClaim.aspect,
          summary: "Authoritative SME superseded legacy document metric.",
          architectural_impact: "Target system departs from legacy baseline.",
          recommended_adjudicator_role: "Project Lead",
          confidence: 0.95,
        };
      }
      return {
        verdict: "contradicts",
        conflict_type: "metric_threshold_mismatch",
        severity: "high",
        conflict_axis: newClaim.aspect,
        summary: `Disjoint numeric bounds on '${newClaim.aspect}': new=${newClaim.metric.operator} ${newClaim.metric.value}${newClaim.metric.unit} vs existing=${existingClaim.metric.operator} ${existingClaim.metric.value}${existingClaim.metric.unit}.`,
        architectural_impact: "Incompatible SLA/capacity targets require architectural trade-off.",
        recommended_adjudicator_role: "Solutions Architect",
        confidence: 0.99,
      };
    }
  }

  // Stage 2B: LLM Semantic Adjudicator
  const verdict = await llm.adjudicateSemanticPair({
    newClaim,
    existingClaim,
    numericRel,
  });

  // Deterministic policy overrides on LLM output
  if (verdict.verdict === "contradicts") {
    if (newSme && existingSmes.size === 1 && existingSmes.has(newSme)) {
      verdict.verdict = "supersedes";
    } else if (existingTier === "legacy_reference" && newAuthWeight >= 0.7) {
      verdict.verdict = "supersedes";
    }
  }

  return verdict;
}

/**
 * Consumer 1: INTERVIEW_TURN_RECORDED (Claim & Conflict Micro-Worker).
 */
export async function processTurnRecordedEvent(
  repo: StateRepository,
  event: OutboxEvent,
  llm: LlmService = llmService
): Promise<void> {
  const payload = event.payload;
  const projectId = event.project_id;
  const sessionId = String(payload.session_id);
  const stakeholderId = String(payload.stakeholder_id);
  const turn = payload.turn as { turn_id: string; text: string };
  const activeGapTaxonomy = (payload.active_gap_taxonomy as RequirementTaxonomy) ?? "Functional.Workflow";
  const activeGapId = (payload.active_gap_id as string) ?? null;

  const stakeholder = repo.getStakeholder(stakeholderId);
  const authorityValues = stakeholder ? Object.values(stakeholder.domain_authority_map) : [];
  const authorityWeight =
    authorityValues.length > 0 ? Math.max(...authorityValues) : 0.8;

  const knownEntities = repo.listDomainEntities(projectId);
  const rawClaims = await llm.extractClaimsFromText({
    utterance: turn.text,
    precedingAgentText: String(payload.preceding_agent_text ?? ""),
    activeGapDescription: String(payload.active_gap_description ?? ""),
    knownEntities: knownEntities.map((e) => ({
      entity_id: e.entity_id,
      canonical_name: e.canonical_name,
    })),
    defaultTaxonomy: activeGapTaxonomy,
  });

  for (const raw of rawClaims) {
    // Deterministic anti-hallucination gate
    if (!verifyVerbatimGrounding(raw.verbatim_quote, turn.text)) {
      continue;
    }

    const resolvedIds = await resolveOrProposeEntities(repo, projectId, raw.entity_mentions);
    const claim: Claim = {
      claim_id: deterministicClaimUuid(sessionId, turn.turn_id, raw.proposition, raw.aspect),
      proposition: raw.proposition,
      taxonomy: raw.taxonomy,
      polarity: raw.polarity,
      epistemic_status: "single_source",
      subject_entity_ids: resolvedIds,
      aspect: raw.aspect,
      metric: raw.metric,
      in_charter_scope: true,
      supersedes_claim_id: null,
      provenance: [
        {
          source_type: "interview_turn",
          source_id: sessionId,
          span_or_turn_id: turn.turn_id,
          stakeholder_id: stakeholderId,
          authority_tier: "authoritative_sme",
          authority_weight: authorityWeight,
          verbatim_quote: raw.verbatim_quote,
          extraction_confidence: raw.extraction_confidence,
          recorded_at: utcNow(),
        },
      ],
      temporal: {
        recorded_at: utcNow(),
        invalidated_at: null,
        valid_from: null,
        valid_to: null,
        extractor_version: "v1.2",
      },
    };

    const [claimEmb] = await embedTexts([claim.proposition]);
    repo.upsertClaim(projectId, claim, claimEmb ?? null);

    // Link gap resolution if active gap exists
    if (activeGapId) {
      const gap = repo.getGap(projectId, activeGapId);
      if (gap) {
        if (!gap.resolved_by_claim_ids.includes(claim.claim_id)) {
          gap.resolved_by_claim_ids.push(claim.claim_id);
        }
        repo.upsertGap(projectId, gap);
        repo.upsertEdge({
          edge_id: `RESOLVED_BY:${projectId}:${gap.gap_id}:${claim.claim_id}`,
          project_id: projectId,
          source_id: gap.gap_id,
          source_label: "KnowledgeGap",
          edge_type: "RESOLVED_BY",
          target_id: claim.claim_id,
          target_label: "Claim",
          properties: { resolution_completeness: "full" },
          recorded_at: utcNow(),
          invalidated_at: null,
        });
      }
    }

    // Stage 2.1: Hybrid candidate retrieval
    const candidates = repo.findConflictCandidates(projectId, claim, claimEmb ?? []);
    for (const existing of candidates) {
      const adjudication = await adjudicateClaimPair({
        newClaim: claim,
        existingClaim: existing,
        llm,
      });

      if (adjudication.verdict === "supersedes") {
        existing.epistemic_status = "superseded";
        existing.temporal.invalidated_at = utcNow();
        repo.upsertClaim(projectId, existing);
        repo.upsertEdge({
          edge_id: `SUPERSEDES:${claim.claim_id}:${existing.claim_id}`,
          project_id: projectId,
          source_id: claim.claim_id,
          source_label: "Claim",
          edge_type: "SUPERSEDES",
          target_id: existing.claim_id,
          target_label: "Claim",
          properties: { reason: adjudication.summary, superseded_at: utcNow() },
          recorded_at: utcNow(),
          invalidated_at: null,
        });
      } else if (adjudication.verdict === "corroborates") {
        // Elevate epistemic status across independent SMEs (merge provenance to satisfy invariant)
        const existingProv = existing.provenance[0];
        if (claim.epistemic_status !== "contested") {
          if (existingProv && claim.provenance.length < 2) {
            claim.provenance.push(existingProv);
          }
          claim.epistemic_status = "corroborated";
          repo.upsertClaim(projectId, claim);
        }
        if (existing.epistemic_status !== "contested") {
          if (existing.provenance.length < 2) {
            existing.provenance.push(claim.provenance[0]!);
          }
          existing.epistemic_status = "corroborated";
          repo.upsertClaim(projectId, existing);
        }
        repo.upsertEdge({
          edge_id: `CORROBORATES:${claim.claim_id}:${existing.claim_id}`,
          project_id: projectId,
          source_id: claim.claim_id,
          source_label: "Claim",
          edge_type: "CORROBORATES",
          target_id: existing.claim_id,
          target_label: "Claim",
          properties: { confidence: adjudication.confidence, detected_at: utcNow() },
          recorded_at: utcNow(),
          invalidated_at: null,
        });
      } else if (adjudication.verdict === "contradicts") {
        const primaryEntityId = claim.subject_entity_ids[0] ?? "PRODUCT_ROOT";
        const existingConflict = repo.findOpenConflictByEntityAndAxis(
          projectId,
          primaryEntityId,
          adjudication.conflict_axis
        );

        claim.epistemic_status = "contested";
        existing.epistemic_status = "contested";
        repo.upsertClaim(projectId, claim);
        repo.upsertClaim(projectId, existing);

        if (existingConflict) {
          // Cluster onto existing Conflict node (increment revision for optimistic concurrency)
          existingConflict.revision += 1;
          const posB = existingConflict.positions[1]!;
          if (!posB.claim_ids.includes(claim.claim_id)) {
            posB.claim_ids.push(claim.claim_id);
          }
          if (stakeholderId && !posB.advocating_stakeholder_ids.includes(stakeholderId)) {
            posB.advocating_stakeholder_ids.push(stakeholderId);
          }
          repo.upsertConflict(projectId, existingConflict, primaryEntityId);
        } else {
          const conflictId = repo.nextId(projectId, "CONF", 4);
          const newConflict: Conflict = {
            conflict_id: conflictId,
            conflict_type: adjudication.conflict_type ?? "direct_contradiction",
            severity: adjudication.severity ?? "high",
            status: "open",
            revision: 1,
            affected_entity_ids: [primaryEntityId],
            conflict_axis: adjudication.conflict_axis,
            summary: adjudication.summary,
            positions: [
              {
                position_id: "POS-A",
                claim_ids: [existing.claim_id],
                advocating_stakeholder_ids: existing.provenance
                  .map((p) => p.stakeholder_id)
                  .filter((id): id is string => Boolean(id)),
                effective_authority_weight: existing.provenance[0]?.authority_weight ?? 0.7,
                summary: existing.proposition.slice(0, 180),
                architectural_impact: adjudication.architectural_impact,
              },
              {
                position_id: "POS-B",
                claim_ids: [claim.claim_id],
                advocating_stakeholder_ids: [stakeholderId],
                effective_authority_weight: authorityWeight,
                summary: claim.proposition.slice(0, 180),
                architectural_impact: adjudication.architectural_impact,
              },
            ],
            recommended_adjudicator_role: adjudication.recommended_adjudicator_role,
            decision: null,
            temporal: {
              recorded_at: utcNow(),
              invalidated_at: null,
              valid_from: null,
              valid_to: null,
              extractor_version: "conflict_v1",
            },
          };
          repo.upsertConflict(projectId, newConflict, primaryEntityId);
          repo.upsertEdge({
            edge_id: `CONTRADICTS:${claim.claim_id}:${existing.claim_id}`,
            project_id: projectId,
            source_id: claim.claim_id,
            source_label: "Claim",
            edge_type: "CONTRADICTS",
            target_id: existing.claim_id,
            target_label: "Claim",
            properties: {
              conflict_id: conflictId,
              contradiction_axis: adjudication.conflict_axis,
            },
            recorded_at: utcNow(),
            invalidated_at: null,
          });
        }
      }
    }
  }
}

/**
 * Consumer 2: INTERVIEW_SESSION_COMPLETED (Macro-Consolidation Worker).
 */
export async function processSessionCompletedEvent(
  repo: StateRepository,
  event: OutboxEvent
): Promise<void> {
  const projectId = event.project_id;
  const payload = event.payload;
  const stakeholderId = String(payload.stakeholder_id);
  const agendaSnapshot = (payload.agenda_snapshot ?? {}) as Record<string, KnowledgeGap>;
  const routingHints = (payload.routing_hints ?? []) as Array<{ gap_id: string; suggested_role: string }>;
  const emergentLeads = (payload.emergent_leads ?? []) as EmergentLead[];

  // 1. Sync session gap statuses back to persistent Gap Ledger
  const resolvedGapIds: string[] = [];
  for (const sessionGap of Object.values(agendaSnapshot)) {
    const stored = repo.getGap(projectId, sessionGap.gap_id);
    if (!stored) continue;
    stored.probe_count = Math.max(stored.probe_count, sessionGap.probe_count);
    for (const ex of sessionGap.excluded_stakeholder_ids) {
      if (!stored.excluded_stakeholder_ids.includes(ex)) {
        stored.excluded_stakeholder_ids.push(ex);
      }
    }
    if (sessionGap.status === "resolved") {
      stored.status = "resolved";
      resolvedGapIds.push(stored.gap_id);
    } else if (sessionGap.status === "deferred_wrong_sme") {
      stored.status = "open"; // Re-open for recommended role
    } else if (sessionGap.status === "partially_answered" && stored.status === "open") {
      stored.status = "partially_answered";
    }
    repo.upsertGap(projectId, stored);
  }

  // 2. Apply WRONG_SME routing hints
  const stakeholders = repo.listStakeholders(projectId);
  for (const hint of routingHints) {
    const gap = repo.getGap(projectId, hint.gap_id);
    if (!gap) continue;
    if (!gap.excluded_stakeholder_ids.includes(stakeholderId)) {
      gap.excluded_stakeholder_ids.push(stakeholderId);
    }
    if (!gap.target_roles.includes(hint.suggested_role)) {
      gap.target_roles.unshift(hint.suggested_role);
    }
    const newOwners = stakeholders
      .filter(
        (s) =>
          s.stakeholder_id !== stakeholderId &&
          (s.role.toLowerCase().includes(hint.suggested_role.toLowerCase()) ||
            hint.suggested_role.toLowerCase().includes(s.role.toLowerCase()))
      )
      .map((s) => s.stakeholder_id);
    gap.assigned_stakeholder_ids = [...new Set([...gap.assigned_stakeholder_ids.filter((id) => id !== stakeholderId), ...newOwners])];
    gap.status = "open";
    repo.upsertGap(projectId, gap);
  }

  // 3. Triage EmergentLeads against ScopeCharter -> KnowledgeGap vs ParkingLotItem
  for (const lead of emergentLeads) {
    if (lead.in_charter_likely) {
      const gapId = repo.nextId(projectId, "GAP", 4);
      const voiInputs = {
        business_risk: 0.85,
        architectural_blast_radius: 0.82,
        uncertainty_level: 0.9,
        downstream_unblock_factor: 0.65,
      };
      const isPolicy = lead.entity_type === "Policy" || lead.entity_type === "DataEntity";
      const newGap: KnowledgeGap = {
        gap_id: gapId,
        taxonomy: isPolicy ? "NFR.Compliance" : "Functional.Workflow",
        origin: "emergent_interview",
        title: `${lead.entity_name} :: emergent_requirements`,
        description: lead.summary,
        target_entity_ids: [`${projectId}:PRODUCT_ROOT`],
        legacy_assumption_claim_id: null,
        draft_question: lead.suggested_follow_up,
        voi_inputs: voiInputs,
        voi_score: computeVoiScore(voiInputs),
        depends_on_gap_ids: [],
        blocks_gap_ids: [],
        target_roles: isPolicy ? ["Compliance", "Security Architect"] : ["Product Owner", "Solutions Architect"],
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
          extractor_version: "macro_v1",
        },
      };
      repo.upsertGap(projectId, newGap);
    } else {
      repo.addParkingLotItem({
        item_id: repo.nextId(projectId, "PARK", 4),
        project_id: projectId,
        summary: `${lead.entity_name}: ${lead.summary}`,
        proposed_by: stakeholderId,
        charter_violation_reason: "Outside initial release Scope Charter boundaries.",
        target_release: "Phase 2 / Backlog",
        created_at: utcNow(),
      });
    }
  }

  // 4. Push live agenda updates to any paused async interview sessions
  const activeAsyncSessions = repo
    .listInterviewSessions(projectId)
    .filter((s) => !s.session_closed && s.budget.channel_mode === "async_thread");

  for (const thread of activeAsyncSessions) {
    const refreshedGaps = repo.fetchTopUnblockedGapsForStakeholder(
      projectId,
      thread.stakeholder_id,
      10
    );
    const refreshedAgenda: Record<string, KnowledgeGap> = {};
    for (const g of refreshedGaps) {
      refreshedAgenda[g.gap_id] = g;
    }
    thread.agenda = refreshedAgenda;
    thread.context_claims = repo.fetchContextClaimBriefs(projectId, []);
    repo.saveInterviewSession(thread);
  }
}

/**
 * Drains all pending outbox events for a project (synchronous in dev/test, worker-ready in prod).
 */
export async function drainOutbox(
  repo: StateRepository,
  projectId?: string,
  llm: LlmService = llmService
): Promise<number> {
  const pending = repo.listPendingOutboxEvents(projectId);
  let processed = 0;
  for (const event of pending) {
    try {
      if (event.event_type === "INTERVIEW_TURN_RECORDED") {
        await processTurnRecordedEvent(repo, event, llm);
      } else if (event.event_type === "INTERVIEW_SESSION_COMPLETED") {
        await processSessionCompletedEvent(repo, event);
      }
      repo.markOutboxProcessed(event.event_id);
      processed++;
    } catch (err) {
      repo.markOutboxProcessed(
        event.event_id,
        err instanceof Error ? err.message : String(err)
      );
    }
  }
  return processed;
}
