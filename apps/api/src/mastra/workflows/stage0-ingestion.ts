import { createHash } from "node:crypto";
import { createStep, createWorkflow } from "@mastra/core";
import {
  type Claim,
  type CoverageMatrixSlot,
  type DomainEntity,
  type KnowledgeGap,
  type ScopeCharter,
  type SpanRelevanceAssessment,
  utcNow,
} from "@req-elicit/shared";
import { z } from "zod";
import { type StateRepository, cosineSimilarity } from "../../db/repository.ts";
import { parseAndChunkDocument } from "../../engines/document-parser.ts";
import { embedTexts } from "../../engines/embeddings.ts";
import {
  buildCoverageMatrix,
  mapAuthority,
  seedBaselineGapLedger,
} from "../../engines/gap-seeder.ts";
import { type LlmService, llmService } from "../llm-service.ts";

function deterministicDocClaimUuid(docId: string, spanId: string, prop: string): string {
  const hex = createHash("sha256").update(`${docId}:${spanId}:${prop.toLowerCase().trim()}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface Stage0Result {
  charter: ScopeCharter;
  entities: DomainEntity[];
  assessments: SpanRelevanceAssessment[];
  claims: Claim[];
  coverage_slots: CoverageMatrixSlot[];
  gaps: KnowledgeGap[];
}

export async function runStage0Pipeline(params: {
  repo: StateRepository;
  projectId: string;
  llm?: LlmService;
  stageAMinCosine?: number;
}): Promise<Stage0Result> {
  const { repo, projectId, llm = llmService, stageAMinCosine = 0.25 } = params;
  const project = repo.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);

  // Step 1: Compile Scope Charter & seed baseline Domain Entities
  let charter = repo.getActiveScopeCharter(projectId);
  if (!charter) {
    charter = await llm.extractScopeCharter({
      projectId,
      productName: project.name,
      productBrief: project.product_brief,
      charterId: repo.nextId(projectId, "CHARTER", 3),
    });
    repo.upsertScopeCharter(charter);
  }

  const entityIdMap: Record<string, string> = {};
  const createdEntities: DomainEntity[] = [];

  // Product root entity
  const productRoot: DomainEntity = {
    entity_id: `${projectId}:PRODUCT_ROOT`,
    project_id: projectId,
    label: "Capability",
    canonical_name: charter.product_name,
    aliases: ["System", "Platform", charter.product_name],
    summary: charter.problem_statement,
    criticality: "supporting",
    is_verified: true,
    properties: { is_product_root: true },
  };
  const [rootEmb] = await embedTexts([`${productRoot.canonical_name} ${productRoot.summary}`]);
  repo.upsertDomainEntity(productRoot, rootEmb ?? null);
  entityIdMap["PRODUCT_ROOT"] = productRoot.entity_id;
  createdEntities.push(productRoot);

  // Seed capabilities, actors, external systems
  const seenActors = new Map<string, string>();
  const seenSystems = new Map<string, string>();

  for (const cap of charter.target_capabilities) {
    const capId = `${projectId}:${cap.temp_id}`;
    entityIdMap[cap.temp_id] = capId;
    const capEntity: DomainEntity = {
      entity_id: capId,
      project_id: projectId,
      label: "Capability",
      canonical_name: cap.canonical_name,
      aliases: [cap.canonical_name.toLowerCase()],
      summary: cap.summary,
      criticality: cap.criticality,
      is_verified: true,
      properties: { temp_id: cap.temp_id },
    };
    const [capEmb] = await embedTexts([`${cap.canonical_name}: ${cap.summary}`]);
    repo.upsertDomainEntity(capEntity, capEmb ?? null);
    createdEntities.push(capEntity);

    for (const actorName of cap.primary_actors) {
      const norm = actorName.toLowerCase().trim();
      let actorId = seenActors.get(norm);
      if (!actorId) {
        actorId = `${projectId}:ACT-${String(seenActors.size + 1).padStart(3, "0")}`;
        seenActors.set(norm, actorId);
        const actorEntity: DomainEntity = {
          entity_id: actorId,
          project_id: projectId,
          label: "Actor",
          canonical_name: actorName,
          aliases: [norm],
          summary: `Primary actor interacting with ${cap.canonical_name}`,
          criticality: "core",
          is_verified: true,
          properties: { actor_type: "human_role" },
        };
        const [aEmb] = await embedTexts([actorName]);
        repo.upsertDomainEntity(actorEntity, aEmb ?? null);
        createdEntities.push(actorEntity);
      }
      repo.upsertEdge({
        edge_id: `PERFORMS:${actorId}:${capId}`,
        project_id: projectId,
        source_id: actorId,
        source_label: "Actor",
        edge_type: "PERFORMS",
        target_id: capId,
        target_label: "Capability",
        properties: { permissions: ["execute"], frequency: "regular" },
        recorded_at: utcNow(),
        invalidated_at: null,
      });
    }

    for (const sysName of cap.mentioned_external_systems) {
      const norm = sysName.toLowerCase().trim();
      let sysId = seenSystems.get(norm);
      if (!sysId) {
        sysId = `${projectId}:SYS-${String(seenSystems.size + 1).padStart(3, "0")}`;
        seenSystems.set(norm, sysId);
        const sysEntity: DomainEntity = {
          entity_id: sysId,
          project_id: projectId,
          label: "ExternalSystem",
          canonical_name: sysName,
          aliases: [norm],
          summary: `External system integrated with ${cap.canonical_name}`,
          criticality: "core",
          is_verified: false,
          properties: { direction: "bidirectional" },
        };
        const [sEmb] = await embedTexts([sysName]);
        repo.upsertDomainEntity(sysEntity, sEmb ?? null);
        createdEntities.push(sysEntity);
      }
      repo.upsertEdge({
        edge_id: `INTEGRATES_WITH:${capId}:${sysId}`,
        project_id: projectId,
        source_id: capId,
        source_label: "Capability",
        edge_type: "INTEGRATES_WITH",
        target_id: sysId,
        target_label: "ExternalSystem",
        properties: { sync_mode: "unknown" },
        recorded_at: utcNow(),
        invalidated_at: null,
      });
    }
  }

  // Step 2: Parse & Triage Background Corpus (Stage A semantic filter -> Stage B LLM judge -> Stage C quarantined extraction)
  const docs = repo.listDocuments(projectId);
  const charterAnchors = [
    charter.problem_statement,
    ...charter.objectives,
    ...charter.in_scope_boundaries,
    ...charter.target_capabilities.map((c) => `${c.canonical_name}: ${c.summary}`),
  ];
  const anchorEmbs = await embedTexts(charterAnchors);

  const allAssessments: SpanRelevanceAssessment[] = [];
  const extractedClaims: Claim[] = [];
  const seenSpanHashes = new Set<string>();

  for (const doc of docs) {
    const { spans } = parseAndChunkDocument({
      docId: doc.doc_id,
      filename: doc.title,
      content: doc.raw_content,
    });
    const dedupSpans = spans.filter((s) => {
      if (seenSpanHashes.has(s.text_hash)) return false;
      seenSpanHashes.add(s.text_hash);
      return true;
    });

    const spanEmbs = await embedTexts(dedupSpans.map((s) => s.contextualized_text));
    const tierCounts: Record<string, number> = {};
    let scoreSum = 0;

    for (let i = 0; i < dedupSpans.length; i++) {
      const span = dedupSpans[i]!;
      const emb = spanEmbs[i]!;
      const maxSim = Math.max(...anchorEmbs.map((ae) => cosineSimilarity(emb, ae)), 0);
      const threshold = span.contains_table ? Math.max(0.15, stageAMinCosine - 0.07) : stageAMinCosine;

      let assessment: SpanRelevanceAssessment;
      if (maxSim < threshold && !span.contains_table) {
        assessment = {
          span_id: span.span_id,
          relevance_tier: "out_of_scope",
          applicability_score: Number(maxSim.toFixed(3)),
          matched_capability_ids: [],
          violates_non_goal: null,
          temporal_signal: "unknown",
          rationale: "Filtered at Stage A semantic similarity gate.",
        };
      } else {
        assessment = await llm.judgeSpanRelevance({
          charter,
          span,
          stageASimilarity: maxSim,
        });
      }

      allAssessments.push(assessment);
      repo.upsertDocumentSpan(projectId, span, assessment, emb);
      tierCounts[assessment.relevance_tier] = (tierCounts[assessment.relevance_tier] ?? 0) + 1;
      scoreSum += assessment.applicability_score;

      // Stage C: Extract quarantined Claims ONLY from authoritative / legacy_reference spans
      if (
        assessment.relevance_tier === "authoritative" ||
        assessment.relevance_tier === "legacy_reference"
      ) {
        const { tier, weight } = mapAuthority(assessment);
        const rawClaims = await llm.extractClaimsFromText({
          utterance: span.raw_text,
          knownEntities: createdEntities.map((e) => ({
            entity_id: e.entity_id,
            canonical_name: e.canonical_name,
          })),
        });

        for (const raw of rawClaims) {
          // Resolve entity mentions to canonical IDs
          const subjectIds = raw.entity_mentions
            .map((m) => {
              const lowerM = m.toLowerCase();
              const match = createdEntities.find(
                (e) =>
                  e.canonical_name.toLowerCase() === lowerM ||
                  e.aliases.some((a) => a.toLowerCase() === lowerM) ||
                  e.canonical_name.toLowerCase().includes(lowerM)
              );
              return match?.entity_id ?? productRoot.entity_id;
            });

          const claim: Claim = {
            claim_id: deterministicDocClaimUuid(doc.doc_id, span.span_id, raw.proposition),
            proposition: raw.proposition,
            taxonomy: raw.taxonomy,
            polarity: raw.polarity,
            // Quarantine invariant: document facts stay unverified_assumption until SME or PM sign-off
            epistemic_status: "unverified_assumption",
            subject_entity_ids: [...new Set(subjectIds)],
            aspect: raw.aspect,
            metric: raw.metric,
            in_charter_scope: true,
            supersedes_claim_id: null,
            provenance: [
              {
                source_type: "background_doc",
                source_id: doc.doc_id,
                span_or_turn_id: span.span_id,
                stakeholder_id: null,
                authority_tier: tier,
                authority_weight: weight,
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
              extractor_version: "stage0_v1",
            },
          };

          const [cEmb] = await embedTexts([claim.proposition]);
          repo.upsertClaim(projectId, claim, cEmb ?? null);
          extractedClaims.push(claim);
        }
      }
    }

    // Update dominant relevance tier rollup on :Document
    const dominant =
      Object.entries(tierCounts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "tangential";
    const avgScore = dedupSpans.length > 0 ? Number((scoreSum / dedupSpans.length).toFixed(3)) : 0;
    repo.upsertDocument({
      ...doc,
      dominant_relevance_tier: dominant,
      relevance_score: avgScore,
    });
  }

  // Step 3: Build Coverage Matrix & Seed Dependency-Ordered Gap Ledger
  const slots = buildCoverageMatrix(charter, entityIdMap);
  const allProjectClaims = repo.listClaims(projectId, false);

  const gaps = await seedBaselineGapLedger({
    charter,
    slots,
    stage0Claims: allProjectClaims,
    docConflictClaimIds: new Set<string>(),
    questionDrafter: llm,
    nextGapId: () => repo.nextId(projectId, "GAP", 4),
  });

  // Auto-assign stakeholders whose roles match target_roles
  const stakeholders = repo.listStakeholders(projectId);
  for (const gap of gaps) {
    const matchedIds = stakeholders
      .filter((s) =>
        gap.target_roles.some(
          (r) =>
            r.toLowerCase() === s.role.toLowerCase() ||
            s.role.toLowerCase().includes(r.toLowerCase()) ||
            r.toLowerCase().includes(s.role.toLowerCase())
        )
      )
      .map((s) => s.stakeholder_id);
    gap.assigned_stakeholder_ids = matchedIds;
    repo.upsertGap(projectId, gap);
  }

  repo.replaceCoverageSlots(projectId, slots);

  return {
    charter,
    entities: createdEntities,
    assessments: allAssessments,
    claims: extractedClaims,
    coverage_slots: slots,
    gaps,
  };
}

// Mastra Workflow wrapper for Stage 0 Ingestion
export function createStage0Workflow(repo: StateRepository) {
  const runStage0Step = createStep({
    id: "run-stage0-ingestion",
    inputSchema: z.object({ projectId: z.string() }),
    outputSchema: z.object({
      charterId: z.string(),
      entityCount: z.number(),
      claimCount: z.number(),
      gapCount: z.number(),
    }),
    execute: async ({ inputData }) => {
      const result = await runStage0Pipeline({ repo, projectId: inputData.projectId });
      return {
        charterId: result.charter.charter_id,
        entityCount: result.entities.length,
        claimCount: result.claims.length,
        gapCount: result.gaps.length,
      };
    },
  });

  return createWorkflow({
    id: "stage0-ingestion-workflow",
    inputSchema: z.object({ projectId: z.string() }),
    outputSchema: z.object({
      charterId: z.string(),
      entityCount: z.number(),
      claimCount: z.number(),
      gapCount: z.number(),
    }),
  })
    .then(runStage0Step)
    .commit();
}
