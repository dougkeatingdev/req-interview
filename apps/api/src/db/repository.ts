import type { Database } from "bun:sqlite";
import {
  type Claim,
  type Conflict,
  type ContextClaimBrief,
  type CoverageMatrixSlot,
  type DecisionBrief,
  type DomainEntity,
  type EARSRequirement,
  type EvaluationScorecard,
  type EvidenceCitation,
  type GraphEdge,
  type GraphEdgeType,
  type GraphNodeLabel,
  type ImpactedRequirementRef,
  type InterviewState,
  type KnowledgeGap,
  type ParkingLotItem,
  type ParsedDocumentSpan,
  type Project,
  type RequirementTaxonomy,
  type ScopeCharter,
  type SpanRelevanceAssessment,
  type Stakeholder,
  utcNow,
} from "@req-elicit/shared";

export interface StoredDocument {
  doc_id: string;
  project_id: string;
  title: string;
  file_hash: string;
  doc_type: string;
  dominant_relevance_tier: string;
  relevance_score: number;
  raw_content: string;
  ingested_at: string;
}

export interface StoredSpan {
  span: ParsedDocumentSpan;
  assessment: SpanRelevanceAssessment | null;
  embedding: number[] | null;
}

export interface OutboxEvent {
  event_id: string;
  project_id: string;
  event_type: string;
  idempotency_key: string | null;
  payload: Record<string, unknown>;
  status: "pending" | "processed" | "failed";
  created_at: string;
  processed_at: string | null;
  error_message: string | null;
}

export interface SynthesisClusterInput {
  primary_entity_id: string;
  entity_name: string;
  entity_type: string;
  taxonomy: RequirementTaxonomy;
  claims: Claim[];
  blocking_conflict_ids: string[];
  blocking_gap_ids: string[];
}

export interface ConflictDossier {
  conflict: Conflict;
  primary_entity_id: string;
  primary_entity_name: string;
  grouped_positions: Array<{
    position_id: string;
    citations: EvidenceCitation[];
  }>;
  impacted_requirements: ImpactedRequirementRef[];
  adjacent_entities: string[];
}

export interface ConvergenceGraphStats {
  total_core_caps: number;
  covered_happy_caps: number;
  covered_error_caps: number;
  open_blocking_conflicts: number;
  open_high_conflicts: number;
  total_reqs: number;
  testable_reqs: number;
  total_must_reqs: number;
  corroborated_must_reqs: number;
  unverified_only_reqs: number;
  open_high_voi_gaps: number;
  covered_or_waived_nfrs: Set<RequirementTaxonomy>;
  recent_claims_per_turn: number | null;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export class StateRepository {
  constructor(public readonly db: Database) {}

  // --- Sequence / ID Allocation ---
  nextId(projectId: string, prefix: string, digits = 4): string {
    const key = `${projectId}:${prefix}`;
    const row = this.db.query<{ current_val: number }, [string]>(
      "SELECT current_val FROM sequences WHERE seq_key = ?"
    ).get(key);
    const next = (row?.current_val ?? 0) + 1;
    this.db.query(
      "INSERT INTO sequences (seq_key, current_val) VALUES (?, ?) ON CONFLICT(seq_key) DO UPDATE SET current_val = excluded.current_val"
    ).run(key, next);
    return `${prefix}-${String(next).padStart(digits, "0")}`;
  }

  // --- Projects ---
  createProject(project: Project): Project {
    this.db.query(
      "INSERT INTO projects (project_id, name, product_brief, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(
      project.project_id,
      project.name,
      project.product_brief,
      project.status,
      project.created_at,
      project.updated_at
    );
    return project;
  }

  listProjects(): Project[] {
    return this.db.query<Project, []>(
      "SELECT project_id, name, product_brief, status, created_at, updated_at FROM projects ORDER BY updated_at DESC"
    ).all();
  }

  getProject(projectId: string): Project | null {
    return this.db.query<Project, [string]>(
      "SELECT project_id, name, product_brief, status, created_at, updated_at FROM projects WHERE project_id = ?"
    ).get(projectId);
  }

  updateProjectStatus(projectId: string, status: Project["status"]): void {
    this.db.query("UPDATE projects SET status = ?, updated_at = ? WHERE project_id = ?").run(
      status,
      utcNow(),
      projectId
    );
  }

  deleteProject(projectId: string): void {
    this.db.query("DELETE FROM projects WHERE project_id = ?").run(projectId);
  }

  // --- Scope Charter ---
  upsertScopeCharter(charter: ScopeCharter): ScopeCharter {
    this.db.query(
      `INSERT INTO scope_charters (charter_id, project_id, version, approved_by_pm, data_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(charter_id) DO UPDATE SET
         version = excluded.version,
         approved_by_pm = excluded.approved_by_pm,
         data_json = excluded.data_json`
    ).run(
      charter.charter_id,
      charter.project_id,
      charter.version,
      charter.approved_by_pm ? 1 : 0,
      JSON.stringify(charter),
      charter.created_at
    );
    return charter;
  }

  getActiveScopeCharter(projectId: string): ScopeCharter | null {
    const row = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM scope_charters WHERE project_id = ? ORDER BY version DESC LIMIT 1"
    ).get(projectId);
    return row ? (JSON.parse(row.data_json) as ScopeCharter) : null;
  }

  // --- Documents & Spans ---
  upsertDocument(doc: StoredDocument): StoredDocument {
    this.db.query(
      `INSERT INTO documents (doc_id, project_id, title, file_hash, doc_type, dominant_relevance_tier, relevance_score, raw_content, ingested_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(doc_id) DO UPDATE SET
         dominant_relevance_tier = excluded.dominant_relevance_tier,
         relevance_score = excluded.relevance_score`
    ).run(
      doc.doc_id,
      doc.project_id,
      doc.title,
      doc.file_hash,
      doc.doc_type,
      doc.dominant_relevance_tier,
      doc.relevance_score,
      doc.raw_content,
      doc.ingested_at
    );
    return doc;
  }

  listDocuments(projectId: string): StoredDocument[] {
    return this.db.query<StoredDocument, [string]>(
      "SELECT * FROM documents WHERE project_id = ? ORDER BY ingested_at DESC"
    ).all(projectId);
  }

  getDocument(docId: string): StoredDocument | null {
    return this.db.query<StoredDocument, [string]>(
      "SELECT * FROM documents WHERE doc_id = ?"
    ).get(docId);
  }

  upsertDocumentSpan(
    projectId: string,
    span: ParsedDocumentSpan,
    assessment: SpanRelevanceAssessment | null,
    embedding: number[] | null
  ): void {
    this.db.query(
      `INSERT INTO document_spans (span_id, doc_id, project_id, ordinal, relevance_tier, applicability_score, temporal_signal, text_hash, embedding_json, data_json, assessment_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(span_id) DO UPDATE SET
         relevance_tier = excluded.relevance_tier,
         applicability_score = excluded.applicability_score,
         temporal_signal = excluded.temporal_signal,
         embedding_json = excluded.embedding_json,
         assessment_json = excluded.assessment_json`
    ).run(
      span.span_id,
      span.doc_id,
      projectId,
      span.ordinal,
      assessment?.relevance_tier ?? "tangential",
      assessment?.applicability_score ?? 0,
      assessment?.temporal_signal ?? "unknown",
      span.text_hash,
      embedding ? JSON.stringify(embedding) : null,
      JSON.stringify(span),
      assessment ? JSON.stringify(assessment) : null
    );
    this.upsertEdge({
      edge_id: `CONTAINS_SPAN:${span.doc_id}:${span.span_id}`,
      project_id: projectId,
      source_id: span.doc_id,
      source_label: "Document",
      edge_type: "CONTAINS_SPAN",
      target_id: span.span_id,
      target_label: "DocumentSpan",
      properties: { ordinal: span.ordinal },
      recorded_at: utcNow(),
      invalidated_at: null,
    });
  }

  listDocumentSpans(projectId: string, docId?: string): StoredSpan[] {
    const rows = docId
      ? this.db.query<{ data_json: string; assessment_json: string | null; embedding_json: string | null }, [string, string]>(
          "SELECT data_json, assessment_json, embedding_json FROM document_spans WHERE project_id = ? AND doc_id = ? ORDER BY ordinal ASC"
        ).all(projectId, docId)
      : this.db.query<{ data_json: string; assessment_json: string | null; embedding_json: string | null }, [string]>(
          "SELECT data_json, assessment_json, embedding_json FROM document_spans WHERE project_id = ? ORDER BY doc_id, ordinal ASC"
        ).all(projectId);

    return rows.map((r) => ({
      span: JSON.parse(r.data_json) as ParsedDocumentSpan,
      assessment: r.assessment_json ? (JSON.parse(r.assessment_json) as SpanRelevanceAssessment) : null,
      embedding: r.embedding_json ? (JSON.parse(r.embedding_json) as number[]) : null,
    }));
  }

  overrideDocumentTier(projectId: string, docId: string, tier: string): void {
    this.db.query(
      "UPDATE documents SET dominant_relevance_tier = ? WHERE project_id = ? AND doc_id = ?"
    ).run(tier, projectId, docId);
    const spans = this.listDocumentSpans(projectId, docId);
    for (const s of spans) {
      const updatedAssessment: SpanRelevanceAssessment = {
        span_id: s.span.span_id,
        relevance_tier: tier as SpanRelevanceAssessment["relevance_tier"],
        applicability_score: tier === "authoritative" ? 0.92 : tier === "legacy_reference" ? 0.72 : 0.35,
        matched_capability_ids: s.assessment?.matched_capability_ids ?? [],
        violates_non_goal: tier === "out_of_scope" ? "PM override" : null,
        temporal_signal: tier === "authoritative" ? "target_state" : tier === "legacy_reference" ? "deprecated_legacy" : "unknown",
        rationale: `PM Stage 0 tier override to ${tier}.`,
      };
      this.upsertDocumentSpan(projectId, s.span, updatedAssessment, s.embedding);
    }
  }

  // --- Stakeholders ---
  upsertStakeholder(s: Stakeholder): Stakeholder {
    this.db.query(
      `INSERT INTO stakeholders (stakeholder_id, project_id, name, role, department, channel_preference, can_adjudicate, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(stakeholder_id) DO UPDATE SET
         name = excluded.name,
         role = excluded.role,
         department = excluded.department,
         channel_preference = excluded.channel_preference,
         can_adjudicate = excluded.can_adjudicate,
         data_json = excluded.data_json`
    ).run(
      s.stakeholder_id,
      s.project_id,
      s.name,
      s.role,
      s.department,
      s.channel_preference,
      s.can_adjudicate ? 1 : 0,
      JSON.stringify(s)
    );
    return s;
  }

  listStakeholders(projectId: string): Stakeholder[] {
    const rows = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM stakeholders WHERE project_id = ? ORDER BY name ASC"
    ).all(projectId);
    return rows.map((r) => JSON.parse(r.data_json) as Stakeholder);
  }

  getStakeholder(stakeholderId: string): Stakeholder | null {
    const row = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM stakeholders WHERE stakeholder_id = ?"
    ).get(stakeholderId);
    return row ? (JSON.parse(row.data_json) as Stakeholder) : null;
  }

  // --- Domain Entities ---
  upsertDomainEntity(entity: DomainEntity, embedding?: number[] | null): DomainEntity {
    this.db.query(
      `INSERT INTO domain_entities (entity_id, project_id, label, canonical_name, criticality, is_verified, embedding_json, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(entity_id) DO UPDATE SET
         canonical_name = excluded.canonical_name,
         criticality = excluded.criticality,
         is_verified = excluded.is_verified,
         embedding_json = COALESCE(excluded.embedding_json, domain_entities.embedding_json),
         data_json = excluded.data_json`
    ).run(
      entity.entity_id,
      entity.project_id,
      entity.label,
      entity.canonical_name,
      entity.criticality,
      entity.is_verified ? 1 : 0,
      embedding ? JSON.stringify(embedding) : null,
      JSON.stringify(entity)
    );
    return entity;
  }

  listDomainEntities(projectId: string): Array<DomainEntity & { embedding?: number[] }> {
    const rows = this.db.query<{ data_json: string; embedding_json: string | null }, [string]>(
      "SELECT data_json, embedding_json FROM domain_entities WHERE project_id = ? ORDER BY label, canonical_name"
    ).all(projectId);
    return rows.map((r) => ({
      ...(JSON.parse(r.data_json) as DomainEntity),
      embedding: r.embedding_json ? (JSON.parse(r.embedding_json) as number[]) : undefined,
    }));
  }

  getDomainEntity(entityId: string): DomainEntity | null {
    const row = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM domain_entities WHERE entity_id = ?"
    ).get(entityId);
    return row ? (JSON.parse(row.data_json) as DomainEntity) : null;
  }

  // --- Coverage Matrix Slots ---
  replaceCoverageSlots(projectId: string, slots: CoverageMatrixSlot[]): void {
    this.db.query("DELETE FROM coverage_slots WHERE project_id = ?").run(projectId);
    const stmt = this.db.query(
      "INSERT INTO coverage_slots (slot_id, project_id, target_entity_id, taxonomy, dimension, status, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    for (const slot of slots) {
      stmt.run(
        `${projectId}:${slot.slot_id}`,
        projectId,
        slot.target_entity_id,
        slot.taxonomy,
        slot.dimension,
        slot.status,
        JSON.stringify(slot)
      );
    }
  }

  listCoverageSlots(projectId: string): CoverageMatrixSlot[] {
    const rows = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM coverage_slots WHERE project_id = ? ORDER BY slot_id ASC"
    ).all(projectId);
    return rows.map((r) => JSON.parse(r.data_json) as CoverageMatrixSlot);
  }

  // --- Claims ---
  upsertClaim(projectId: string, claim: Claim, embedding?: number[] | null): Claim {
    this.db.query(
      `INSERT INTO claims (claim_id, project_id, taxonomy, aspect, epistemic_status, in_charter_scope, invalidated_at, embedding_json, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(claim_id) DO UPDATE SET
         epistemic_status = excluded.epistemic_status,
         in_charter_scope = excluded.in_charter_scope,
         invalidated_at = excluded.invalidated_at,
         embedding_json = COALESCE(excluded.embedding_json, claims.embedding_json),
         data_json = excluded.data_json`
    ).run(
      claim.claim_id,
      projectId,
      claim.taxonomy,
      claim.aspect,
      claim.epistemic_status,
      claim.in_charter_scope ? 1 : 0,
      claim.temporal.invalidated_at,
      embedding ? JSON.stringify(embedding) : null,
      JSON.stringify(claim)
    );

    // Maintain ABOUT and DERIVED_FROM edges
    for (const eid of claim.subject_entity_ids) {
      const entity = this.getDomainEntity(eid);
      this.upsertEdge({
        edge_id: `ABOUT:${claim.claim_id}:${eid}:${claim.aspect}`,
        project_id: projectId,
        source_id: claim.claim_id,
        source_label: "Claim",
        edge_type: "ABOUT",
        target_id: eid,
        target_label: (entity?.label ?? "Capability") as GraphNodeLabel,
        properties: { aspect: claim.aspect },
        recorded_at: claim.temporal.recorded_at,
        invalidated_at: claim.temporal.invalidated_at,
      });
    }

    for (const prov of claim.provenance) {
      const targetLabel: GraphNodeLabel =
        prov.source_type === "interview_turn"
          ? "InterviewTurn"
          : prov.source_type === "hitl_decision"
            ? "Decision"
            : "DocumentSpan";
      this.upsertEdge({
        edge_id: `DERIVED_FROM:${claim.claim_id}:${prov.span_or_turn_id}`,
        project_id: projectId,
        source_id: claim.claim_id,
        source_label: "Claim",
        edge_type: "DERIVED_FROM",
        target_id: prov.span_or_turn_id,
        target_label: targetLabel,
        properties: {
          verbatim_quote: prov.verbatim_quote,
          extraction_confidence: prov.extraction_confidence,
          authority_tier: prov.authority_tier,
          authority_weight: prov.authority_weight,
          stakeholder_id: prov.stakeholder_id,
        },
        recorded_at: prov.recorded_at,
        invalidated_at: null,
      });
    }

    return claim;
  }

  listClaims(projectId: string, includeInvalidated = true): Claim[] {
    const sql = includeInvalidated
      ? "SELECT data_json FROM claims WHERE project_id = ? ORDER BY rowid DESC"
      : "SELECT data_json FROM claims WHERE project_id = ? AND invalidated_at IS NULL ORDER BY rowid DESC";
    return this.db.query<{ data_json: string }, [string]>(sql).all(projectId).map((r) => JSON.parse(r.data_json) as Claim);
  }

  getClaim(claimId: string): Claim | null {
    const row = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM claims WHERE claim_id = ?"
    ).get(claimId);
    return row ? (JSON.parse(row.data_json) as Claim) : null;
  }

  /**
   * Stage 2.1: Hybrid Candidate Retrieval (Structural + Vector similarity on same entities).
   */
  findConflictCandidates(
    projectId: string,
    newClaim: Claim,
    newClaimEmbedding: number[],
    minSim = 0.78
  ): Claim[] {
    const rows = this.db.query<{ data_json: string; embedding_json: string | null }, [string, string]>(
      `SELECT data_json, embedding_json FROM claims
       WHERE project_id = ?
         AND claim_id <> ?
         AND invalidated_at IS NULL
         AND epistemic_status IN ('unverified_assumption', 'single_source', 'corroborated', 'contested')`
    ).all(projectId, newClaim.claim_id);

    const targetEntitySet = new Set(newClaim.subject_entity_ids);
    const hits: Claim[] = [];

    for (const r of rows) {
      const candidate = JSON.parse(r.data_json) as Claim;
      const sharesEntity = candidate.subject_entity_ids.some((eid) => targetEntitySet.has(eid));
      if (!sharesEntity) continue;

      // Branch A: Exact entity + aspect match
      if (candidate.aspect === newClaim.aspect) {
        hits.push(candidate);
        continue;
      }

      // Branch B: Vector similarity fallback on same entity (catches aspect drift)
      if (r.embedding_json && newClaimEmbedding.length > 0) {
        const candEmb = JSON.parse(r.embedding_json) as number[];
        if (cosineSimilarity(newClaimEmbedding, candEmb) >= minSim) {
          hits.push(candidate);
        }
      }
    }

    return hits.slice(0, 12);
  }

  // --- Knowledge Gaps (Gap Ledger) ---
  upsertGap(projectId: string, gap: KnowledgeGap): KnowledgeGap {
    const voi = gap.voi_score ?? 0.5;
    this.db.query(
      `INSERT INTO knowledge_gaps (gap_id, project_id, taxonomy, origin, status, voi_score, probe_count, max_probe_depth, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(gap_id) DO UPDATE SET
         status = excluded.status,
         voi_score = excluded.voi_score,
         probe_count = excluded.probe_count,
         data_json = excluded.data_json`
    ).run(
      `${projectId}:${gap.gap_id}`,
      projectId,
      gap.taxonomy,
      gap.origin,
      gap.status,
      voi,
      gap.probe_count,
      gap.max_probe_depth,
      JSON.stringify(gap)
    );

    for (const eid of gap.target_entity_ids) {
      const entity = this.getDomainEntity(eid);
      this.upsertEdge({
        edge_id: `TARGETS:${projectId}:${gap.gap_id}:${eid}`,
        project_id: projectId,
        source_id: gap.gap_id,
        source_label: "KnowledgeGap",
        edge_type: "TARGETS",
        target_id: eid,
        target_label: (entity?.label ?? "Capability") as GraphNodeLabel,
        properties: { taxonomy: gap.taxonomy },
        recorded_at: gap.temporal.recorded_at,
        invalidated_at: null,
      });
    }

    for (const depId of gap.depends_on_gap_ids) {
      this.upsertEdge({
        edge_id: `DEPENDS_ON:${projectId}:${gap.gap_id}:${depId}`,
        project_id: projectId,
        source_id: gap.gap_id,
        source_label: "KnowledgeGap",
        edge_type: "DEPENDS_ON",
        target_id: depId,
        target_label: "KnowledgeGap",
        properties: { blocking_type: "hard" },
        recorded_at: gap.temporal.recorded_at,
        invalidated_at: null,
      });
    }

    for (const sid of gap.assigned_stakeholder_ids) {
      this.upsertEdge({
        edge_id: `ASSIGNED_TO:${projectId}:${gap.gap_id}:${sid}`,
        project_id: projectId,
        source_id: gap.gap_id,
        source_label: "KnowledgeGap",
        edge_type: "ASSIGNED_TO",
        target_id: sid,
        target_label: "Stakeholder",
        properties: { assigned_at: utcNow() },
        recorded_at: gap.temporal.recorded_at,
        invalidated_at: null,
      });
    }

    return gap;
  }

  listGaps(projectId: string): KnowledgeGap[] {
    const rows = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM knowledge_gaps WHERE project_id = ? ORDER BY voi_score DESC"
    ).all(projectId);
    return rows.map((r) => JSON.parse(r.data_json) as KnowledgeGap);
  }

  getGap(projectId: string, gapId: string): KnowledgeGap | null {
    const row = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM knowledge_gaps WHERE gap_id = ?"
    ).get(`${projectId}:${gapId}`);
    return row ? (JSON.parse(row.data_json) as KnowledgeGap) : null;
  }

  /**
   * Operational Query 1: Build the highest-VOI, unblocked interview agenda for a specific SME.
   */
  fetchTopUnblockedGapsForStakeholder(
    projectId: string,
    stakeholderId: string,
    limit = 10
  ): KnowledgeGap[] {
    const stakeholder = this.getStakeholder(stakeholderId);
    const allGaps = this.listGaps(projectId);
    const resolvedIds = new Set(
      allGaps.filter((g) => g.status === "resolved" || g.status === "waived_out_of_scope").map((g) => g.gap_id)
    );

    const eligible = allGaps.filter((g) => {
      if (g.status !== "open" && g.status !== "partially_answered" && g.status !== "scheduled") {
        return false;
      }
      if (g.probe_count >= g.max_probe_depth) return false;
      if (g.excluded_stakeholder_ids.includes(stakeholderId)) return false;

      // Check assignment or role match
      const isDirectlyAssigned = g.assigned_stakeholder_ids.includes(stakeholderId);
      const roleMatches =
        stakeholder != null &&
        g.target_roles.some(
          (r) =>
            r.toLowerCase() === stakeholder.role.toLowerCase() ||
            stakeholder.role.toLowerCase().includes(r.toLowerCase()) ||
            r.toLowerCase().includes(stakeholder.role.toLowerCase())
        );
      if (!isDirectlyAssigned && !roleMatches) return false;

      // Respect hard DAG dependencies
      const hasUnresolvedDep = g.depends_on_gap_ids.some((depId) => !resolvedIds.has(depId));
      if (hasUnresolvedDep) return false;

      return true;
    });

    return eligible.sort((a, b) => (b.voi_score ?? 0) - (a.voi_score ?? 0)).slice(0, limit);
  }

  fetchContextClaimBriefs(projectId: string, entityIds: string[]): ContextClaimBrief[] {
    const entitySet = new Set(entityIds);
    const entities = new Map(this.listDomainEntities(projectId).map((e) => [e.entity_id, e.canonical_name]));
    const stakeholders = new Map(this.listStakeholders(projectId).map((s) => [s.stakeholder_id, `${s.name} (${s.role})`]));
    const docs = new Map(this.listDocuments(projectId).map((d) => [d.doc_id, d.title]));

    const claims = this.listClaims(projectId, false).filter(
      (c) =>
        c.epistemic_status !== "rejected" &&
        c.epistemic_status !== "superseded" &&
        (entitySet.size === 0 || c.subject_entity_ids.some((eid) => entitySet.has(eid)))
    );

    return claims.slice(0, 20).map((c) => {
      const prov = c.provenance[0]!;
      const sourceLabel =
        (prov.stakeholder_id ? stakeholders.get(prov.stakeholder_id) : null) ??
        docs.get(prov.source_id) ??
        prov.source_id;
      return {
        claim_id: c.claim_id,
        entity_names: c.subject_entity_ids.map((eid) => entities.get(eid) ?? eid),
        aspect: c.aspect,
        proposition: c.proposition,
        source_label: sourceLabel,
        authority_weight: prov.authority_weight,
      };
    });
  }

  // --- Conflicts & Adjudication ---
  upsertConflict(projectId: string, conflict: Conflict, primaryEntityId?: string): Conflict {
    const entityId = primaryEntityId ?? conflict.affected_entity_ids[0] ?? "PRODUCT_ROOT";
    this.db.query(
      `INSERT INTO conflicts (conflict_id, project_id, primary_entity_id, conflict_axis, severity, status, revision, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(conflict_id) DO UPDATE SET
         severity = excluded.severity,
         status = excluded.status,
         revision = excluded.revision,
         data_json = excluded.data_json`
    ).run(
      `${projectId}:${conflict.conflict_id}`,
      projectId,
      entityId,
      conflict.conflict_axis,
      conflict.severity,
      conflict.status,
      conflict.revision,
      JSON.stringify(conflict)
    );

    for (const pos of conflict.positions) {
      for (const cid of pos.claim_ids) {
        this.upsertEdge({
          edge_id: `INVOLVES:${projectId}:${conflict.conflict_id}:${cid}`,
          project_id: projectId,
          source_id: conflict.conflict_id,
          source_label: "Conflict",
          edge_type: "INVOLVES",
          target_id: cid,
          target_label: "Claim",
          properties: {
            position_label: pos.position_id,
            authority_weight: pos.effective_authority_weight,
          },
          recorded_at: conflict.temporal.recorded_at,
          invalidated_at: null,
        });
      }
    }

    return conflict;
  }

  listConflicts(projectId: string): Conflict[] {
    const rows = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM conflicts WHERE project_id = ? ORDER BY rowid DESC"
    ).all(projectId);
    return rows.map((r) => JSON.parse(r.data_json) as Conflict);
  }

  getConflict(projectId: string, conflictId: string): Conflict | null {
    const row = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM conflicts WHERE conflict_id = ?"
    ).get(`${projectId}:${conflictId}`);
    return row ? (JSON.parse(row.data_json) as Conflict) : null;
  }

  findOpenConflictByEntityAndAxis(
    projectId: string,
    primaryEntityId: string,
    conflictAxis: string
  ): Conflict | null {
    const row = this.db.query<{ data_json: string }, [string, string, string]>(
      `SELECT data_json FROM conflicts
       WHERE project_id = ? AND primary_entity_id = ? AND conflict_axis = ? AND status IN ('open', 'probed_in_interview', 'escalated_hitl')
       LIMIT 1`
    ).get(projectId, primaryEntityId, conflictAxis);
    return row ? (JSON.parse(row.data_json) as Conflict) : null;
  }

  // --- Decision Briefs ---
  saveDecisionBrief(brief: DecisionBrief): DecisionBrief {
    this.db.query(
      `INSERT INTO decision_briefs (brief_id, project_id, conflict_id, conflict_revision, data_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(brief_id) DO UPDATE SET data_json = excluded.data_json`
    ).run(
      `${brief.project_id}:${brief.brief_id}`,
      brief.project_id,
      brief.conflict_id,
      brief.conflict_revision,
      JSON.stringify(brief),
      brief.generated_at
    );
    return brief;
  }

  getLatestDecisionBrief(projectId: string, conflictId: string): DecisionBrief | null {
    const row = this.db.query<{ data_json: string }, [string, string]>(
      "SELECT data_json FROM decision_briefs WHERE project_id = ? AND conflict_id = ? ORDER BY conflict_revision DESC, created_at DESC LIMIT 1"
    ).get(projectId, conflictId);
    return row ? (JSON.parse(row.data_json) as DecisionBrief) : null;
  }

  /**
   * Blast-Radius Projection Query for Decision Brief compilation.
   */
  fetchConflictDossier(projectId: string, conflictId: string): ConflictDossier | null {
    const conflict = this.getConflict(projectId, conflictId);
    if (!conflict) return null;

    const primaryEntityId = conflict.affected_entity_ids[0] ?? "PRODUCT_ROOT";
    const entity = this.getDomainEntity(primaryEntityId);
    const stakeholders = new Map(this.listStakeholders(projectId).map((s) => [s.stakeholder_id, `${s.name} (${s.role})`]));
    const docs = new Map(this.listDocuments(projectId).map((d) => [d.doc_id, d.title]));

    const grouped_positions = conflict.positions.map((pos) => {
      const citations: EvidenceCitation[] = [];
      for (const cid of pos.claim_ids) {
        const claim = this.getClaim(cid);
        if (!claim) continue;
        const prov = claim.provenance[0]!;
        const sourceLabel =
          (prov.stakeholder_id ? stakeholders.get(prov.stakeholder_id) : null) ??
          docs.get(prov.source_id) ??
          prov.source_id;
        citations.push({
          claim_id: claim.claim_id,
          source_label: sourceLabel,
          stakeholder_id: prov.stakeholder_id,
          authority_weight: prov.authority_weight,
          proposition: claim.proposition,
          verbatim_quote: prov.verbatim_quote,
          source_ref: prov.span_or_turn_id,
        });
      }
      return { position_id: pos.position_id, citations };
    });

    const involvedClaimIds = new Set(conflict.positions.flatMap((p) => p.claim_ids));
    const impacted_requirements: ImpactedRequirementRef[] = this.listRequirements(projectId)
      .filter(
        (r) =>
          r.blocking_conflict_ids.includes(conflictId) ||
          r.source_claim_ids.some((cid) => involvedClaimIds.has(cid))
      )
      .map((r) => ({
        req_id: r.req_id,
        ears_statement: r.ears_statement ?? "",
        priority: r.priority,
        status: r.status,
      }));

    const edges = this.listEdges(projectId);
    const neighborIds = new Set<string>();
    for (const e of edges) {
      if (["INTEGRATES_WITH", "READS", "WRITES", "GOVERNS", "PERFORMS"].includes(e.edge_type)) {
        if (e.source_id === primaryEntityId) neighborIds.add(e.target_id);
        if (e.target_id === primaryEntityId) neighborIds.add(e.source_id);
      }
    }
    const entityMap = new Map(this.listDomainEntities(projectId).map((e) => [e.entity_id, e.canonical_name]));
    const adjacent_entities = [...neighborIds].map((id) => entityMap.get(id) ?? id);

    return {
      conflict,
      primary_entity_id: primaryEntityId,
      primary_entity_name: entity?.canonical_name ?? primaryEntityId,
      grouped_positions,
      impacted_requirements,
      adjacent_entities,
    };
  }

  // --- Requirements ---
  upsertRequirement(projectId: string, req: EARSRequirement): EARSRequirement {
    this.db.query(
      `INSERT INTO requirements (req_id, project_id, req_type, taxonomy, priority, status, lint_passed, needs_recompile, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(req_id) DO UPDATE SET
         priority = excluded.priority,
         status = excluded.status,
         lint_passed = excluded.lint_passed,
         needs_recompile = excluded.needs_recompile,
         data_json = excluded.data_json`
    ).run(
      `${projectId}:${req.req_id}`,
      projectId,
      req.req_type,
      req.taxonomy,
      req.priority,
      req.status,
      req.lint_result?.passed ? 1 : 0,
      req.needs_recompile ? 1 : 0,
      JSON.stringify(req)
    );

    for (const cid of req.source_claim_ids) {
      this.upsertEdge({
        edge_id: `SYNTHESIZED_FROM:${projectId}:${req.req_id}:${cid}`,
        project_id: projectId,
        source_id: req.req_id,
        source_label: "Requirement",
        edge_type: "SYNTHESIZED_FROM",
        target_id: cid,
        target_label: "Claim",
        properties: { contribution_role: "primary" },
        recorded_at: req.temporal.recorded_at,
        invalidated_at: null,
      });
    }

    for (const eid of req.constrained_entity_ids) {
      const entity = this.getDomainEntity(eid);
      this.upsertEdge({
        edge_id: `CONSTRAINS:${projectId}:${req.req_id}:${eid}`,
        project_id: projectId,
        source_id: req.req_id,
        source_label: "Requirement",
        edge_type: "CONSTRAINS",
        target_id: eid,
        target_label: (entity?.label ?? "Capability") as GraphNodeLabel,
        properties: { coverage_weight: 1.0 },
        recorded_at: req.temporal.recorded_at,
        invalidated_at: null,
      });
    }

    for (const ac of req.acceptance_criteria) {
      this.upsertEdge({
        edge_id: `VERIFIED_BY:${projectId}:${req.req_id}:${ac.ac_id}`,
        project_id: projectId,
        source_id: req.req_id,
        source_label: "Requirement",
        edge_type: "VERIFIED_BY",
        target_id: ac.ac_id,
        target_label: "AcceptanceCriterion",
        properties: { mandatory: true, verification_method: ac.verification_method },
        recorded_at: req.temporal.recorded_at,
        invalidated_at: null,
      });
    }

    for (const kid of req.blocking_conflict_ids) {
      this.upsertEdge({
        edge_id: `BLOCKED_BY:${projectId}:${req.req_id}:${kid}`,
        project_id: projectId,
        source_id: req.req_id,
        source_label: "Requirement",
        edge_type: "BLOCKED_BY",
        target_id: kid,
        target_label: "Conflict",
        properties: { blocking_severity: "high" },
        recorded_at: req.temporal.recorded_at,
        invalidated_at: null,
      });
    }

    return req;
  }

  listRequirements(projectId: string): EARSRequirement[] {
    const rows = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM requirements WHERE project_id = ? ORDER BY req_type ASC, taxonomy ASC, req_id ASC"
    ).all(projectId);
    return rows.map((r) => JSON.parse(r.data_json) as EARSRequirement);
  }

  getRequirement(projectId: string, reqId: string): EARSRequirement | null {
    const row = this.db.query<{ data_json: string }, [string]>(
      "SELECT data_json FROM requirements WHERE req_id = ?"
    ).get(`${projectId}:${reqId}`);
    return row ? (JSON.parse(row.data_json) as EARSRequirement) : null;
  }

  // --- Parking Lot ---
  addParkingLotItem(item: ParkingLotItem): ParkingLotItem {
    this.db.query(
      `INSERT INTO parking_lot_items (item_id, project_id, summary, proposed_by, charter_violation_reason, target_release, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `${item.project_id}:${item.item_id}`,
      item.project_id,
      item.summary,
      item.proposed_by,
      item.charter_violation_reason,
      item.target_release,
      item.created_at
    );
    return item;
  }

  listParkingLotItems(projectId: string): ParkingLotItem[] {
    const rows = this.db.query<ParkingLotItem, [string]>(
      "SELECT item_id, project_id, summary, proposed_by, charter_violation_reason, target_release, created_at FROM parking_lot_items WHERE project_id = ? ORDER BY created_at DESC"
    ).all(projectId);
    return rows.map((r) => ({
      ...r,
      item_id: r.item_id.startsWith(`${projectId}:`) ? r.item_id.slice(projectId.length + 1) : r.item_id,
    }));
  }

  // --- Interview Sessions ---
  saveInterviewSession(state: InterviewState): InterviewState {
    const now = utcNow();
    const status = state.session_closed ? "completed" : "active";
    this.db.query(
      `INSERT INTO interview_sessions (session_id, project_id, stakeholder_id, channel_mode, status, state_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         status = excluded.status,
         state_json = excluded.state_json,
         updated_at = excluded.updated_at`
    ).run(
      state.session_id,
      state.project_id,
      state.stakeholder_id,
      state.budget.channel_mode,
      status,
      JSON.stringify(state),
      now,
      now
    );

    this.upsertEdge({
      edge_id: `PARTICIPATED_IN:${state.stakeholder_id}:${state.session_id}`,
      project_id: state.project_id,
      source_id: state.stakeholder_id,
      source_label: "Stakeholder",
      edge_type: "PARTICIPATED_IN",
      target_id: state.session_id,
      target_label: "InterviewSession",
      properties: { role_at_session: state.stakeholder_role },
      recorded_at: now,
      invalidated_at: null,
    });

    return state;
  }

  getInterviewSession(sessionId: string): InterviewState | null {
    const row = this.db.query<{ state_json: string }, [string]>(
      "SELECT state_json FROM interview_sessions WHERE session_id = ?"
    ).get(sessionId);
    return row ? (JSON.parse(row.state_json) as InterviewState) : null;
  }

  listInterviewSessions(projectId: string): InterviewState[] {
    const rows = this.db.query<{ state_json: string }, [string]>(
      "SELECT state_json FROM interview_sessions WHERE project_id = ? ORDER BY updated_at DESC"
    ).all(projectId);
    return rows.map((r) => JSON.parse(r.state_json) as InterviewState);
  }

  // --- Graph Edges ---
  upsertEdge(edge: GraphEdge): void {
    this.db.query(
      `INSERT INTO graph_edges (edge_id, project_id, source_id, source_label, edge_type, target_id, target_label, properties_json, recorded_at, invalidated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(edge_id) DO UPDATE SET
         properties_json = excluded.properties_json,
         invalidated_at = excluded.invalidated_at`
    ).run(
      edge.edge_id,
      edge.project_id,
      edge.source_id,
      edge.source_label,
      edge.edge_type,
      edge.target_id,
      edge.target_label,
      JSON.stringify(edge.properties),
      edge.recorded_at,
      edge.invalidated_at
    );
  }

  listEdges(projectId: string, edgeType?: GraphEdgeType): GraphEdge[] {
    const rows = edgeType
      ? this.db.query<{
          edge_id: string;
          project_id: string;
          source_id: string;
          source_label: GraphNodeLabel;
          edge_type: GraphEdgeType;
          target_id: string;
          target_label: GraphNodeLabel;
          properties_json: string;
          recorded_at: string;
          invalidated_at: string | null;
        }, [string, string]>(
          "SELECT * FROM graph_edges WHERE project_id = ? AND edge_type = ?"
        ).all(projectId, edgeType)
      : this.db.query<{
          edge_id: string;
          project_id: string;
          source_id: string;
          source_label: GraphNodeLabel;
          edge_type: GraphEdgeType;
          target_id: string;
          target_label: GraphNodeLabel;
          properties_json: string;
          recorded_at: string;
          invalidated_at: string | null;
        }, [string]>(
          "SELECT * FROM graph_edges WHERE project_id = ?"
        ).all(projectId);

    return rows.map((r) => ({
      edge_id: r.edge_id,
      project_id: r.project_id,
      source_id: r.source_id,
      source_label: r.source_label,
      edge_type: r.edge_type,
      target_id: r.target_id,
      target_label: r.target_label,
      properties: JSON.parse(r.properties_json) as Record<string, unknown>,
      recorded_at: r.recorded_at,
      invalidated_at: r.invalidated_at,
    }));
  }

  // --- Transactional Outbox ---
  enqueueOutboxEvent(
    projectId: string,
    eventType: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string
  ): OutboxEvent {
    const event: OutboxEvent = {
      event_id: `EVT-${crypto.randomUUID().slice(0, 8)}`,
      project_id: projectId,
      event_type: eventType,
      idempotency_key: idempotencyKey ?? null,
      payload,
      status: "pending",
      created_at: utcNow(),
      processed_at: null,
      error_message: null,
    };
    this.db.query(
      `INSERT OR IGNORE INTO outbox_events (event_id, project_id, event_type, idempotency_key, payload_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`
    ).run(
      event.event_id,
      event.project_id,
      event.event_type,
      event.idempotency_key,
      JSON.stringify(event.payload),
      event.created_at
    );
    return event;
  }

  listPendingOutboxEvents(projectId?: string): OutboxEvent[] {
    const rows = projectId
      ? this.db.query<{
          event_id: string;
          project_id: string;
          event_type: string;
          idempotency_key: string | null;
          payload_json: string;
          status: "pending" | "processed" | "failed";
          created_at: string;
          processed_at: string | null;
          error_message: string | null;
        }, [string]>(
          "SELECT * FROM outbox_events WHERE status = 'pending' AND project_id = ? ORDER BY created_at ASC"
        ).all(projectId)
      : this.db.query<{
          event_id: string;
          project_id: string;
          event_type: string;
          idempotency_key: string | null;
          payload_json: string;
          status: "pending" | "processed" | "failed";
          created_at: string;
          processed_at: string | null;
          error_message: string | null;
        }, []>(
          "SELECT * FROM outbox_events WHERE status = 'pending' ORDER BY created_at ASC"
        ).all();

    return rows.map((r) => ({
      ...r,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
    }));
  }

  markOutboxProcessed(eventId: string, errorMessage?: string): void {
    this.db.query(
      "UPDATE outbox_events SET status = ?, processed_at = ?, error_message = ? WHERE event_id = ?"
    ).run(errorMessage ? "failed" : "processed", utcNow(), errorMessage ?? null, eventId);
  }

  // --- Synthesis Input Projection ---
  getSynthesisClusters(projectId: string, filterEntityId?: string): SynthesisClusterInput[] {
    const entities = this.listDomainEntities(projectId).filter(
      (e) =>
        e.criticality !== "out_of_scope" &&
        (!filterEntityId || e.entity_id === filterEntityId)
    );
    const entityMap = new Map(entities.map((e) => [e.entity_id, e]));

    // Exclude claims that lost an adjudicated conflict
    const conflicts = this.listConflicts(projectId);
    const defeatedClaimIds = new Set<string>();
    const openConflictsByClaim = new Map<string, string[]>();

    for (const k of conflicts) {
      if (k.status === "resolved" && k.decision?.winning_position_id) {
        for (const pos of k.positions) {
          if (pos.position_id !== k.decision.winning_position_id) {
            for (const cid of pos.claim_ids) defeatedClaimIds.add(cid);
          }
        }
      } else if (k.status !== "resolved") {
        for (const pos of k.positions) {
          for (const cid of pos.claim_ids) {
            const arr = openConflictsByClaim.get(cid) ?? [];
            arr.push(k.conflict_id);
            openConflictsByClaim.set(cid, arr);
          }
        }
      }
    }

    // Active claims (excluding unverified_assumption, superseded, rejected, defeated)
    const activeClaims = this.listClaims(projectId, false).filter(
      (c) =>
        c.in_charter_scope &&
        (c.epistemic_status === "single_source" ||
          c.epistemic_status === "corroborated" ||
          c.epistemic_status === "contested") &&
        !defeatedClaimIds.has(c.claim_id)
    );

    const openGaps = this.listGaps(projectId).filter(
      (g) => g.status === "open" || g.status === "partially_answered"
    );

    const clusterMap = new Map<string, SynthesisClusterInput>();
    for (const claim of activeClaims) {
      for (const eid of claim.subject_entity_ids) {
        const entity = entityMap.get(eid);
        if (!entity) continue;
        const key = `${eid}::${claim.taxonomy}`;
        let cluster = clusterMap.get(key);
        if (!cluster) {
          const blockingGaps = openGaps
            .filter((g) => g.target_entity_ids.includes(eid) && g.taxonomy === claim.taxonomy)
            .map((g) => g.gap_id);
          cluster = {
            primary_entity_id: eid,
            entity_name: entity.canonical_name,
            entity_type: entity.label,
            taxonomy: claim.taxonomy,
            claims: [],
            blocking_conflict_ids: [],
            blocking_gap_ids: blockingGaps,
          };
          clusterMap.set(key, cluster);
        }
        cluster.claims.push(claim);
        for (const kid of openConflictsByClaim.get(claim.claim_id) ?? []) {
          if (!cluster.blocking_conflict_ids.includes(kid)) {
            cluster.blocking_conflict_ids.push(kid);
          }
        }
      }
    }

    return [...clusterMap.values()].sort((a, b) =>
      `${a.entity_name}:${a.taxonomy}`.localeCompare(`${b.entity_name}:${b.taxonomy}`)
    );
  }

  // --- Convergence Scorecard Aggregation ---
  getConvergenceGraphStats(projectId: string): ConvergenceGraphStats {
    const entities = this.listDomainEntities(projectId);
    const coreCaps = entities.filter((e) => e.label === "Capability" && e.criticality === "core");
    const reqs = this.listRequirements(projectId).filter((r) => r.status !== "deprecated");
    const edges = this.listEdges(projectId);
    const claimsById = new Map(this.listClaims(projectId, true).map((c) => [c.claim_id, c]));
    const gaps = this.listGaps(projectId);
    const conflicts = this.listConflicts(projectId);

    const actorPerformsCap = new Set(
      edges.filter((e) => e.edge_type === "PERFORMS").map((e) => e.target_id)
    );

    let coveredHappyCaps = 0;
    let coveredErrorCaps = 0;
    for (const cap of coreCaps) {
      const capReqs = reqs.filter(
        (r) => r.req_type === "functional" && r.constrained_entity_ids.includes(cap.entity_id)
      );
      if (capReqs.length > 0 && actorPerformsCap.has(cap.entity_id)) {
        coveredHappyCaps++;
      }
      if (capReqs.some((r) => r.ears_pattern === "unwanted_behavior")) {
        coveredErrorCaps++;
      }
    }

    const openConflicts = conflicts.filter((k) => k.status !== "resolved");
    const openBlocking = openConflicts.filter((k) => k.severity === "blocking").length;
    const openHigh = openConflicts.filter((k) => k.severity === "high").length;

    let testableReqs = 0;
    let totalMust = 0;
    let corroboratedMust = 0;
    let unverifiedOnly = 0;

    const coveredOrWaivedNfrs = new Set<RequirementTaxonomy>();

    for (const r of reqs) {
      const lintPassed = r.lint_result?.passed === true;
      if (lintPassed && r.acceptance_criteria.length > 0) {
        testableReqs++;
      }
      if (r.req_type === "non_functional" && lintPassed) {
        coveredOrWaivedNfrs.add(r.taxonomy);
      }

      const sourceClaims = r.source_claim_ids
        .map((cid) => claimsById.get(cid))
        .filter((c): c is Claim => Boolean(c));
      const isCorroborated = sourceClaims.some((c) => c.epistemic_status === "corroborated");
      const isOnlyUnverified =
        sourceClaims.length > 0 &&
        sourceClaims.every((c) => c.epistemic_status === "unverified_assumption");

      if (r.priority === "must") {
        totalMust++;
        if (isCorroborated) corroboratedMust++;
      }
      if (isOnlyUnverified) unverifiedOnly++;
    }

    for (const g of gaps) {
      if (g.status === "waived_out_of_scope" && g.taxonomy.startsWith("NFR.")) {
        coveredOrWaivedNfrs.add(g.taxonomy);
      }
    }

    const openHighVoiGaps = gaps.filter(
      (g) => (g.status === "open" || g.status === "partially_answered") && (g.voi_score ?? 0) >= 0.7
    ).length;

    // Recent marginal claims/turn across last 3 completed sessions
    const completedSessions = this.listInterviewSessions(projectId)
      .filter((s) => s.session_closed)
      .slice(0, 3);
    let recentClaimsPerTurn: number | null = null;
    if (completedSessions.length >= 3) {
      const totalTurns = completedSessions.reduce((acc, s) => acc + s.budget.sme_turns_used, 0);
      const totalClaims = completedSessions.reduce((acc, s) => acc + s.buffered_claims.length, 0);
      recentClaimsPerTurn = totalTurns > 0 ? Number((totalClaims / totalTurns).toFixed(3)) : null;
    }

    return {
      total_core_caps: coreCaps.length,
      covered_happy_caps: coveredHappyCaps,
      covered_error_caps: coveredErrorCaps,
      open_blocking_conflicts: openBlocking,
      open_high_conflicts: openHigh,
      total_reqs: reqs.length,
      testable_reqs: testableReqs,
      total_must_reqs: totalMust,
      corroborated_must_reqs: corroboratedMust,
      unverified_only_reqs: unverifiedOnly,
      open_high_voi_gaps: openHighVoiGaps,
      covered_or_waived_nfrs: coveredOrWaivedNfrs,
      recent_claims_per_turn: recentClaimsPerTurn,
    };
  }

  // --- Eval Runs ---
  saveEvalRun(runId: string, scorecard: EvaluationScorecard): void {
    this.db.query(
      "INSERT INTO eval_runs (run_id, scenario_id, scorecard_json, created_at) VALUES (?, ?, ?, ?)"
    ).run(runId, scorecard.scenario_id, JSON.stringify(scorecard), scorecard.run_at);
  }

  listEvalRuns(): Array<{ run_id: string; scorecard: EvaluationScorecard }> {
    return this.db.query<{ run_id: string; scorecard_json: string }, []>(
      "SELECT run_id, scorecard_json FROM eval_runs ORDER BY created_at DESC LIMIT 20"
    ).all().map((r) => ({
      run_id: r.run_id,
      scorecard: JSON.parse(r.scorecard_json) as EvaluationScorecard,
    }));
  }
}
