import {
  type Claim,
  type CoverageMatrixSlot,
  type DomainTrigger,
  type GapOrigin,
  type KnowledgeGap,
  type RequirementTaxonomy,
  type ScopeCharter,
  type SourceAuthorityTier,
  type SpanRelevanceAssessment,
  computeVoiScore,
  utcNow,
} from "@req-elicit/shared";

interface NFRBlueprintEntry {
  taxonomy: RequirementTaxonomy;
  dimension: string;
  default_roles: string[];
  required_trigger: DomainTrigger | null;
  base_blast_radius: number;
}

export const ISO_25010_2023_BLUEPRINT: NFRBlueprintEntry[] = [
  {
    taxonomy: "NFR.PerformanceEfficiency",
    dimension: "time_behavior_latency",
    default_roles: ["Solutions Architect", "Product Owner"],
    required_trigger: null,
    base_blast_radius: 0.8,
  },
  {
    taxonomy: "NFR.PerformanceEfficiency",
    dimension: "capacity_and_peak_load",
    default_roles: ["Solutions Architect", "Ops/SRE"],
    required_trigger: null,
    base_blast_radius: 0.78,
  },
  {
    taxonomy: "NFR.Security",
    dimension: "authn_authz_and_confidentiality",
    default_roles: ["Security Architect"],
    required_trigger: null,
    base_blast_radius: 0.92,
  },
  {
    taxonomy: "NFR.Security",
    dimension: "accountability_audit_logging",
    default_roles: ["Security Architect", "Compliance"],
    required_trigger: "regulated_compliance",
    base_blast_radius: 0.85,
  },
  {
    taxonomy: "NFR.Security",
    dimension: "attack_resistance_and_rate_limits",
    default_roles: ["Security Architect", "Ops/SRE"],
    required_trigger: "high_concurrency_public",
    base_blast_radius: 0.85,
  },
  {
    taxonomy: "NFR.Reliability",
    dimension: "availability_sla_and_rto_rpo",
    default_roles: ["Ops/SRE", "Product Owner"],
    required_trigger: null,
    base_blast_radius: 0.88,
  },
  {
    taxonomy: "NFR.Reliability",
    dimension: "offline_fault_tolerance",
    default_roles: ["Mobile Lead", "Solutions Architect"],
    required_trigger: "offline_or_mobile_usage",
    base_blast_radius: 0.84,
  },
  {
    taxonomy: "NFR.Compatibility",
    dimension: "external_interoperability_contracts",
    default_roles: ["Solutions Architect", "Integration SME"],
    required_trigger: "external_third_party_apis",
    base_blast_radius: 0.86,
  },
  {
    taxonomy: "NFR.Usability",
    dimension: "interaction_capability_and_accessibility",
    default_roles: ["Product Owner", "UX Lead"],
    required_trigger: null,
    base_blast_radius: 0.65,
  },
  {
    taxonomy: "NFR.Maintainability",
    dimension: "modularity_and_observability",
    default_roles: ["Engineering Lead", "Ops/SRE"],
    required_trigger: null,
    base_blast_radius: 0.6,
  },
  {
    taxonomy: "NFR.Portability",
    dimension: "flexibility_deployment_and_scalability",
    default_roles: ["Ops/SRE", "Solutions Architect"],
    required_trigger: null,
    base_blast_radius: 0.72,
  },
  {
    taxonomy: "NFR.Compliance",
    dimension: "data_residency_and_retention",
    default_roles: ["Compliance", "Security Architect"],
    required_trigger: "handles_pii_or_phi",
    base_blast_radius: 0.95,
  },
  {
    taxonomy: "NFR.Compliance",
    dimension: "fail_safe_and_operational_constraints",
    default_roles: ["Safety Lead", "Solutions Architect"],
    required_trigger: "safety_critical_operations",
    base_blast_radius: 0.95,
  },
];

const FUNCTIONAL_DIMENSIONS: Array<{ dimension: string; roles: string[]; base_blast: number }> = [
  { dimension: "happy_path", roles: ["Product Owner", "End-User SME"], base_blast: 0.9 },
  { dimension: "error_handling", roles: ["Product Owner", "Engineering Lead"], base_blast: 0.75 },
  { dimension: "rbac_permissions", roles: ["Security Architect", "Product Owner"], base_blast: 0.82 },
  {
    dimension: "data_and_integration_contracts",
    roles: ["Solutions Architect", "Integration SME"],
    base_blast: 0.85,
  },
];

/**
 * Deterministic Authority Mapping so noisy PDFs never outweigh human SMEs.
 */
export function mapAuthority(
  assessment: SpanRelevanceAssessment
): { tier: SourceAuthorityTier; weight: number } {
  if (assessment.relevance_tier === "authoritative") {
    if (assessment.temporal_signal === "target_state") {
      return { tier: "current_doc", weight: 0.75 };
    }
    return { tier: "current_doc", weight: 0.6 };
  }
  if (assessment.relevance_tier === "legacy_reference") {
    return { tier: "legacy_reference", weight: 0.35 };
  }
  return { tier: "unverified_inference", weight: 0.15 };
}

export function getApplicableNfrsForCharter(charter: ScopeCharter): Set<RequirementTaxonomy> {
  const triggers = new Set(charter.domain_triggers);
  const applicable = new Set<RequirementTaxonomy>();
  for (const entry of ISO_25010_2023_BLUEPRINT) {
    if (entry.required_trigger === null || triggers.has(entry.required_trigger)) {
      applicable.add(entry.taxonomy);
    }
  }
  return applicable;
}

export function buildCoverageMatrix(
  charter: ScopeCharter,
  entityIdMap: Record<string, string>
): CoverageMatrixSlot[] {
  const slots: CoverageMatrixSlot[] = [];
  let counter = 1;

  // 1. Functional slots per chartered capability
  for (const cap of charter.target_capabilities) {
    const eid = entityIdMap[cap.temp_id] ?? cap.temp_id;
    for (const dim of FUNCTIONAL_DIMENSIONS) {
      if (
        dim.dimension === "data_and_integration_contracts" &&
        cap.mentioned_external_systems.length === 0
      ) {
        continue;
      }
      slots.push({
        slot_id: `SLOT-${String(counter).padStart(4, "0")}`,
        target_entity_id: eid,
        target_entity_name: cap.canonical_name,
        taxonomy:
          dim.dimension === "data_and_integration_contracts"
            ? "Functional.Integration"
            : "Functional.Workflow",
        dimension: dim.dimension,
        default_target_roles: dim.roles,
        status: "uncovered",
        matched_claim_ids: [],
        legacy_claim_id: null,
        has_quantified_metric: false,
      });
      counter++;
    }
  }

  // 2. Applicable ISO/IEC 25010:2023 NFR slots at the Product / System level
  const productEntityId = entityIdMap["PRODUCT_ROOT"] ?? "PRODUCT_ROOT";
  const activeTriggers = new Set(charter.domain_triggers);
  for (const entry of ISO_25010_2023_BLUEPRINT) {
    if (entry.required_trigger !== null && !activeTriggers.has(entry.required_trigger)) {
      continue;
    }
    slots.push({
      slot_id: `SLOT-${String(counter).padStart(4, "0")}`,
      target_entity_id: productEntityId,
      target_entity_name: charter.product_name,
      taxonomy: entry.taxonomy,
      dimension: entry.dimension,
      default_target_roles: entry.default_roles,
      status: "uncovered",
      matched_claim_ids: [],
      legacy_claim_id: null,
      has_quantified_metric: false,
    });
    counter++;
  }

  return slots;
}

export function wireBaselineDependencies(gaps: KnowledgeGap[]): void {
  const byKey = new Map<string, string>();
  for (const g of gaps) {
    const ent = g.target_entity_ids[0] ?? "ROOT";
    const dimKey = (g.title.split("::").pop() ?? "").trim().toLowerCase();
    byKey.set(`${ent}::${dimKey}`, g.gap_id);
  }

  for (const g of gaps) {
    const ent = g.target_entity_ids[0] ?? "ROOT";
    const dimKey = (g.title.split("::").pop() ?? "").trim().toLowerCase();
    if (dimKey === "error_handling" || dimKey === "rbac_permissions") {
      const parent = byKey.get(`${ent}::happy_path`);
      if (parent && parent !== g.gap_id && !g.depends_on_gap_ids.includes(parent)) {
        g.depends_on_gap_ids.push(parent);
      }
    } else if (dimKey === "accountability_audit_logging") {
      const parent = byKey.get(`${ent}::authn_authz_and_confidentiality`);
      if (parent && parent !== g.gap_id && !g.depends_on_gap_ids.includes(parent)) {
        g.depends_on_gap_ids.push(parent);
      }
    }
  }

  const gapMap = new Map(gaps.map((g) => [g.gap_id, g]));
  for (const g of gaps) {
    for (const depId of g.depends_on_gap_ids) {
      const dep = gapMap.get(depId);
      if (dep && !dep.blocks_gap_ids.includes(g.gap_id)) {
        dep.blocks_gap_ids.push(g.gap_id);
      }
    }
  }
}

export interface QuestionDrafter {
  draftConfirmationQuestion(params: {
    entity_name: string;
    dimension: string;
    legacy_proposition: string;
    legacy_source: string;
  }): Promise<string>;
  draftDiscrepancyQuestion(params: {
    entity_name: string;
    dimension: string;
    competing_propositions: string[];
  }): Promise<string>;
  draftOpenQuestion(params: {
    entity_name: string;
    dimension: string;
    taxonomy: string;
    charter_summary: string;
  }): Promise<string>;
}

export async function seedBaselineGapLedger(params: {
  charter: ScopeCharter;
  slots: CoverageMatrixSlot[];
  stage0Claims: Claim[];
  docConflictClaimIds: Set<string>;
  questionDrafter: QuestionDrafter;
  nextGapId: () => string;
}): Promise<KnowledgeGap[]> {
  const { charter, slots, stage0Claims, docConflictClaimIds, questionDrafter, nextGapId } = params;
  const seededGaps: KnowledgeGap[] = [];

  for (const slot of slots) {
    const matchingClaims = stage0Claims.filter(
      (c) =>
        (c.subject_entity_ids.includes(slot.target_entity_id) ||
          slot.target_entity_id === "PRODUCT_ROOT") &&
        (c.taxonomy === slot.taxonomy ||
          c.aspect.toLowerCase().includes(slot.dimension.split("_")[0]!.toLowerCase()))
    );

    const authoritative = matchingClaims.filter(
      (c) => c.provenance[0]?.authority_tier === "current_doc"
    );
    const legacyOnly = matchingClaims.filter(
      (c) => c.provenance[0]?.authority_tier === "legacy_reference"
    );

    const hasDocConflict = matchingClaims.some((c) => docConflictClaimIds.has(c.claim_id));
    const hasMetric = matchingClaims.some((c) => c.metric !== null);

    slot.matched_claim_ids = matchingClaims.map((c) => c.claim_id);
    slot.has_quantified_metric = hasMetric;

    if (hasDocConflict) {
      slot.status = "conflicting_docs";
    } else if (authoritative.length > 0 && (hasMetric || !slot.taxonomy.startsWith("NFR."))) {
      slot.status = "authoritative_complete";
      continue;
    } else if (authoritative.length > 0) {
      slot.status = "authoritative_partial";
    } else if (legacyOnly.length > 0) {
      slot.status = "legacy_only";
      slot.legacy_claim_id = legacyOnly[0]!.claim_id;
    } else {
      slot.status = "uncovered";
    }

    let origin: GapOrigin;
    let uncertainty: number;
    let draftQuestion: string;
    let desc: string;

    if (slot.status === "legacy_only") {
      origin = "legacy_doc_assumption";
      const legacyClaim = legacyOnly[0]!;
      uncertainty = 0.65;
      draftQuestion = await questionDrafter.draftConfirmationQuestion({
        entity_name: slot.target_entity_name,
        dimension: slot.dimension,
        legacy_proposition: legacyClaim.proposition,
        legacy_source: legacyClaim.provenance[0]!.source_id,
      });
      desc = `Legacy document ${legacyClaim.provenance[0]!.source_id} states: '${legacyClaim.proposition}'. Confirm whether target state retains or replaces this.`;
    } else if (slot.status === "conflicting_docs") {
      origin = "legacy_doc_assumption";
      uncertainty = 0.95;
      draftQuestion = await questionDrafter.draftDiscrepancyQuestion({
        entity_name: slot.target_entity_name,
        dimension: slot.dimension,
        competing_propositions: matchingClaims.slice(0, 3).map((c) => c.proposition),
      });
      desc = `Background documents contradict each other on ${slot.target_entity_name} (${slot.dimension}).`;
    } else {
      origin = slot.taxonomy.startsWith("NFR.") ? "nfr_checklist" : "charter_skeleton";
      uncertainty = slot.status === "authoritative_partial" ? 0.7 : 0.9;
      draftQuestion = await questionDrafter.draftOpenQuestion({
        entity_name: slot.target_entity_name,
        dimension: slot.dimension,
        taxonomy: slot.taxonomy,
        charter_summary: charter.problem_statement,
      });
      desc = `Baseline ${slot.dimension.replace(/_/g, " ")} requirements for ${slot.target_entity_name} are missing from authoritative docs.`;
    }

    const blastRadius =
      slot.taxonomy === "NFR.Security" ||
      slot.taxonomy === "NFR.Compliance" ||
      slot.taxonomy === "Functional.Integration"
        ? 0.88
        : 0.75;

    const voiInputs = {
      business_risk: slot.taxonomy.startsWith("Functional.") ? 0.8 : 0.75,
      architectural_blast_radius: blastRadius,
      uncertainty_level: uncertainty,
      downstream_unblock_factor: slot.dimension === "happy_path" ? 0.85 : 0.45,
    };

    seededGaps.push({
      gap_id: nextGapId(),
      taxonomy: slot.taxonomy,
      origin,
      title: `${slot.target_entity_name} :: ${slot.dimension}`,
      description: desc,
      target_entity_ids: [slot.target_entity_id],
      legacy_assumption_claim_id: slot.legacy_claim_id,
      draft_question: draftQuestion,
      voi_inputs: voiInputs,
      voi_score: computeVoiScore(voiInputs),
      depends_on_gap_ids: [],
      blocks_gap_ids: [],
      target_roles: slot.default_target_roles,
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
        extractor_version: "stage0_v1",
      },
    });
  }

  wireBaselineDependencies(seededGaps);
  return seededGaps;
}
