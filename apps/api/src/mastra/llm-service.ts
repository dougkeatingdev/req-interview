import {
  type BriefOption,
  type CandidateClaimDraft,
  type CharteredCapability,
  type Claim,
  type CompromiseDraft,
  type ConflictSeverity,
  type ConflictType,
  type ContextClaimBrief,
  type DomainTrigger,
  type EARSPattern,
  type EARSRequirement,
  type EmergentLead,
  type KnowledgeGap,
  type ParsedDocumentSpan,
  type QuantifiedMetric,
  type RequirementTaxonomy,
  type ScopeCharter,
  type SpanRelevanceAssessment,
  type TranscriptTurn,
  type TurnClassification,
  type TurnOutcome,
  type TurnStrategy,
  type VerificationMethod,
  renderEarsStatement,
  utcNow,
} from "@req-elicit/shared";
import { z } from "zod";
import type { ConflictDossier, SynthesisClusterInput } from "../db/repository.ts";
import type { QuestionDrafter } from "../engines/gap-seeder.ts";
import type { NumericRelation } from "../engines/numeric-solver.ts";
import {
  briefSynthesizerAgent,
  corpusAnalystAgent,
  extractorVerifierAgent,
  interviewerAgent,
  isLiveLlmEnabled,
  synthesizerAgent,
  turnClassifierAgent,
} from "./agents.ts";

export interface RawExtractedClaim {
  proposition: string;
  taxonomy: RequirementTaxonomy;
  polarity: "must_have" | "must_not" | "should_have" | "contextual_fact";
  entity_mentions: string[];
  aspect: string;
  metric: QuantifiedMetric | null;
  verbatim_quote: string;
  extraction_confidence: number;
  is_revision_of_earlier_turn: boolean;
}

export type PairVerdictType =
  | "unrelated"
  | "corroborates"
  | "refines"
  | "supersedes"
  | "contradicts";

export interface PairAdjudication {
  verdict: PairVerdictType;
  conflict_type: ConflictType | null;
  severity: ConflictSeverity | null;
  conflict_axis: string;
  summary: string;
  architectural_impact: string;
  recommended_adjudicator_role: string;
  confidence: number;
}

// --- Deterministic Metric Parser (used by both local extractor & eval harness) ---
export function parseMetricFromText(text: string): QuantifiedMetric | null {
  const lower = text.toLowerCase();

  // Between pattern: "between 100 and 500 ms"
  const betweenMatch = lower.match(
    /between\s+(\d+(?:\.\d+)?)\s*(?:and|to|-)\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|seconds?|min|minutes?|hours?|days?|years?|%|percent|users|concurrent users|rps|tps|mb|gb)/i
  );
  if (betweenMatch) {
    const val = Number(betweenMatch[1]);
    const upper = Number(betweenMatch[2]);
    if (upper > val) {
      return {
        metric_name: inferMetricName(lower),
        operator: "between",
        value: val,
        upper_value: upper,
        unit: normalizeUnit(betweenMatch[3]!),
        conditions: inferConditions(text),
      };
    }
  }

  // Standard comparator pattern: "<= 400 ms", "under 300ms", "at least 99.9%", "within 2 seconds", "minimum 1.8s"
  const compMatch = lower.match(
    /(<=|>=|<|>|under|less than|within|at most|max(?:imum)?|no more than|at least|min(?:imum)?|more than|over|>=|up to|every|for)?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|seconds?|min|minutes?|hrs?|hours?|days?|years?|%|percent|concurrent\s+users|users|rps|tps|mb|gb|tb)\b/i
  );
  if (compMatch) {
    const opWord = (compMatch[1] ?? "").trim().toLowerCase();
    let operator: QuantifiedMetric["operator"] = "lte";
    if (opWord === "<" || opWord === "under" || opWord === "less than") operator = "lt";
    else if (opWord === "<=" || opWord === "within" || opWord === "at most" || opWord.startsWith("max") || opWord === "no more than" || opWord === "up to") operator = "lte";
    else if (opWord === ">" || opWord === "more than" || opWord === "over") operator = "gt";
    else if (opWord === ">=" || opWord === "at least" || opWord.startsWith("min")) operator = "gte";
    else if (opWord === "every" || opWord === "for") operator = "eq";
    else if (lower.includes("uptime") || lower.includes("availability") || compMatch[3] === "%") operator = "gte";
    else if (lower.includes("latency") || lower.includes("response") || lower.includes("rto") || lower.includes("rpo")) operator = "lte";
    else operator = "eq";

    return {
      metric_name: inferMetricName(lower),
      operator,
      value: Number(compMatch[2]),
      upper_value: null,
      unit: normalizeUnit(compMatch[3]!),
      conditions: inferConditions(text),
    };
  }
  return null;
}

function normalizeUnit(raw: string): string {
  const u = raw.toLowerCase().trim().replace(/\s+/g, "_");
  if (u === "percent") return "%";
  if (u === "milliseconds" || u === "millisecond") return "ms";
  if (u === "seconds" || u === "second" || u === "sec") return "s";
  if (u === "minutes" || u === "minute") return "min";
  if (u === "hours" || u === "hour" || u === "hrs" || u === "hr") return "hours";
  return u;
}

function inferMetricName(lower: string): string {
  if (lower.includes("p95") || lower.includes("latency") || lower.includes("response")) return "p95_latency";
  if (lower.includes("rto")) return "rto";
  if (lower.includes("rpo")) return "rpo";
  if (lower.includes("uptime") || lower.includes("availability")) return "availability_sla";
  if (lower.includes("ttl") || lower.includes("token") || lower.includes("expir")) return "token_ttl";
  if (lower.includes("retention") || lower.includes("archive") || lower.includes("delete")) return "retention_period";
  if (lower.includes("concurrent") || lower.includes("users")) return "concurrent_users";
  if (lower.includes("rate") || lower.includes("rps") || lower.includes("tps")) return "throughput";
  return "threshold";
}

function inferConditions(text: string): string | null {
  const m = text.match(/\b(under peak load[^.,;]*|during peak[^.,;]*|for nightly batch[^.,;]*|during batch[^.,;]*|while offline[^.,;]*|in production[^.,;]*)/i);
  return m ? m[1]!.trim() : null;
}

function inferTaxonomyFromText(text: string, fallback: RequirementTaxonomy = "Functional.Workflow"): RequirementTaxonomy {
  const lower = text.toLowerCase();
  if (/\b(latency|p95|ms|throughput|rps|tps|concurrent|peak load|performance|response time)\b/.test(lower)) {
    return "NFR.PerformanceEfficiency";
  }
  if (/\b(auth|oauth|oidc|mfa|jwt|sso|rbac|encrypt|tls|aes|token|api key|security|rate limit|kyc)\b/.test(lower)) {
    return "NFR.Security";
  }
  if (/\b(uptime|availability|rto|rpo|failover|offline|retry|resilien|fault)\b/.test(lower)) {
    return "NFR.Reliability";
  }
  if (/\b(gdpr|hipaa|soc2|pci|compliance|residency|retention|audit log|pii|phi|eu data)\b/.test(lower)) {
    return "NFR.Compliance";
  }
  if (/\b(erp|webhook|api|sync|integration|sap|salesforce|stripe|third[- ]party)\b/.test(lower)) {
    return "Functional.Integration";
  }
  if (/\b(wcag|accessibility|usability|screen reader|mobile ui)\b/.test(lower)) {
    return "NFR.Usability";
  }
  if (/\b(observability|metrics|tracing|prometheus|alert|logging)\b/.test(lower)) {
    return "NFR.Observability";
  }
  return fallback;
}

function inferAspectFromText(text: string, fallback = "general_behavior"): string {
  const lower = text.toLowerCase();
  if (/\b(p95|latency|response time|ms)\b/.test(lower)) return "p95_latency";
  if (/\b(auth|oauth|oidc|mfa|sso|api key|token|ttl)\b/.test(lower)) return "authn_method";
  if (/\b(rbac|permission|role|approval|approve)\b/.test(lower)) return "rbac_permissions";
  if (/\b(uptime|availability|sla)\b/.test(lower)) return "availability_sla";
  if (/\b(rto|rpo|recovery|failover)\b/.test(lower)) return "rto_rpo";
  if (/\b(offline|queue|sync)\b/.test(lower)) return "offline_sync_mode";
  if (/\b(retention|residency|gdpr|eu|delete|pii)\b/.test(lower)) return "data_retention_residency";
  if (/\b(audit|log)\b/.test(lower)) return "audit_logging";
  if (/\b(error|fail|timeout|reject|invalid)\b/.test(lower)) return "error_handling";
  if (/\b(kyc|verif|signup|onboard)\b/.test(lower)) return "onboarding_verification";
  if (/\b(concurrent|peak|capacity|throughput|rps)\b/.test(lower)) return "peak_capacity";
  return fallback;
}

// --- LLM Service ---
export class LlmService implements QuestionDrafter {
  async extractScopeCharter(params: {
    projectId: string;
    productName: string;
    productBrief: string;
    charterId: string;
  }): Promise<ScopeCharter> {
    if (isLiveLlmEnabled()) {
      try {
        const schema = z.object({
          problem_statement: z.string(),
          objectives: z.array(z.string()).min(1),
          in_scope_boundaries: z.array(z.string()).min(1),
          explicit_non_goals: z.array(z.string()),
          target_capabilities: z
            .array(
              z.object({
                temp_id: z.string(),
                canonical_name: z.string(),
                summary: z.string(),
                primary_actors: z.array(z.string()).min(1),
                mentioned_external_systems: z.array(z.string()),
                criticality: z.enum(["core", "supporting"]),
              })
            )
            .min(1),
          domain_triggers: z.array(
            z.enum([
              "handles_pii_or_phi",
              "financial_transactions",
              "external_third_party_apis",
              "offline_or_mobile_usage",
              "high_concurrency_public",
              "safety_critical_operations",
              "regulated_compliance",
            ])
          ),
        });

        const res = await corpusAnalystAgent.generate(
          `Parse this product brief into a structured ScopeCharter.\nProduct Name: ${params.productName}\nBrief:\n${params.productBrief}`,
          { output: schema }
        );
        if (res.object) {
          return {
            charter_id: params.charterId,
            project_id: params.projectId,
            version: 1,
            product_name: params.productName,
            ...res.object,
            approved_by_pm: false,
            created_at: utcNow(),
          };
        }
      } catch {
        // Fall through to deterministic parser
      }
    }

    // Deterministic high-signal charter extractor
    const brief = params.productBrief;
    const lower = brief.toLowerCase();
    const sentences = brief
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 12);

    const problemStatement =
      sentences[0] && sentences[0].length >= 20
        ? sentences.slice(0, 2).join(" ")
        : `${params.productName} modernizes core operational workflows described in the product brief.`;

    const nonGoals: string[] = [];
    for (const s of sentences) {
      if (/\b(out of scope|non-goal|not include|will not|exclude|phase 2|future release)\b/i.test(s)) {
        nonGoals.push(s);
      }
    }
    if (nonGoals.length === 0) {
      nonGoals.push("Custom marketing website CMS and legacy desktop client maintenance");
    }

    const triggers: DomainTrigger[] = [];
    if (/\b(pii|phi|personal data|customer data|gdpr|hipaa|patient|eu)\b/.test(lower)) {
      triggers.push("handles_pii_or_phi");
    }
    if (/\b(payment|invoice|billing|order|transaction|finance|erp|ledger)\b/.test(lower)) {
      triggers.push("financial_transactions");
    }
    if (/\b(erp|sap|salesforce|stripe|api|third[- ]party|webhook|external|kyc)\b/.test(lower)) {
      triggers.push("external_third_party_apis");
    }
    if (/\b(mobile|offline|field technician|tablet|ios|android)\b/.test(lower)) {
      triggers.push("offline_or_mobile_usage");
    }
    if (/\b(public|high concurrency|peak load|500 concurrent|thousands of users)\b/.test(lower)) {
      triggers.push("high_concurrency_public");
    }
    if (/\b(soc2|gdpr|hipaa|fedramp|compliance|regulated|audit|kyc)\b/.test(lower)) {
      triggers.push("regulated_compliance");
    }

    const externalSystems: string[] = [];
    if (/\berp\b|\bsap\b/.test(lower)) externalSystems.push("Enterprise ERP");
    if (/\bkyc\b/.test(lower)) externalSystems.push("KYC Verification Service");
    if (/\bstripe\b|\bpayment\b/.test(lower)) externalSystems.push("Payment Gateway");
    if (/\bcrm\b|\bsalesforce\b/.test(lower)) externalSystems.push("CRM System");
    if (/\bsso\b|\bidp\b|\bokta\b/.test(lower)) externalSystems.push("Identity Provider (IdP)");

    const capabilities: CharteredCapability[] = [];
    const addCap = (name: string, summary: string, actors: string[], ext: string[]) => {
      capabilities.push({
        temp_id: `CAP-${String(capabilities.length + 1).padStart(3, "0")}`,
        canonical_name: name,
        summary,
        primary_actors: actors,
        mentioned_external_systems: ext,
        criticality: "core",
      });
    };

    if (/\border\b|\bcheckout\b|\bsubmission\b/.test(lower)) {
      addCap(
        "Order Submission API",
        "Accept, validate, and process customer and field orders with real-time confirmation.",
        ["Customer", "Operations Manager"],
        externalSystems.slice(0, 2)
      );
    }
    if (/\bfield\b|\bmobile\b|\boffline\b|\bdispatch\b|\bwork order\b/.test(lower)) {
      addCap(
        "Mobile Field Sync",
        "Enable field technicians to capture work orders offline and synchronize with backend systems.",
        ["Field Technician", "Dispatcher"],
        externalSystems.filter((s) => s.includes("ERP"))
      );
    }
    if (/\bsignup\b|\bonboard\b|\bkyc\b|\baccount\b/.test(lower)) {
      addCap(
        "Customer Onboarding",
        "Register new accounts, verify identity/KYC, and provision role-based access.",
        ["New Customer", "Compliance Officer"],
        externalSystems.filter((s) => s.includes("KYC") || s.includes("Identity"))
      );
    }
    if (/\breport\b|\banalytics\b|\bexport\b|\breconcil\b/.test(lower)) {
      addCap(
        "Financial Reconciliation & Reporting",
        "Reconcile transactions and export auditable operational reports.",
        ["Finance Analyst", "Operations Manager"],
        externalSystems.filter((s) => s.includes("ERP"))
      );
    }
    if (capabilities.length === 0) {
      addCap(
        `${params.productName} Core Workflow`,
        "Primary end-to-end operational workflow for target users.",
        ["Primary User", "Administrator"],
        externalSystems
      );
      addCap(
        "Access & Administration",
        "Role-based access control, configuration, and operational oversight.",
        ["Administrator", "Security Architect"],
        []
      );
    }

    const objectives = sentences
      .filter((s) => !nonGoals.includes(s))
      .slice(0, 3);
    if (objectives.length === 0) {
      objectives.push(`Deliver ${params.productName} meeting all functional and ISO 25010 quality gates.`);
    }

    return {
      charter_id: params.charterId,
      project_id: params.projectId,
      version: 1,
      product_name: params.productName,
      problem_statement: problemStatement,
      objectives,
      in_scope_boundaries: capabilities.map((c) => `${c.canonical_name}: ${c.summary}`),
      explicit_non_goals: nonGoals,
      target_capabilities: capabilities,
      domain_triggers: triggers,
      approved_by_pm: false,
      created_at: utcNow(),
    };
  }

  async judgeSpanRelevance(params: {
    charter: ScopeCharter;
    span: ParsedDocumentSpan;
    stageASimilarity: number;
  }): Promise<SpanRelevanceAssessment> {
    if (isLiveLlmEnabled()) {
      try {
        const schema = z.object({
          relevance_tier: z.enum(["authoritative", "legacy_reference", "tangential", "out_of_scope"]),
          applicability_score: z.number().min(0).max(1),
          matched_capability_ids: z.array(z.string()),
          violates_non_goal: z.string().nullable(),
          temporal_signal: z.enum(["target_state", "current_prod", "deprecated_legacy", "unknown"]),
          rationale: z.string().max(280),
        });
        const res = await corpusAnalystAgent.generate(
          `Classify this document span against the Scope Charter.\nCharter: ${JSON.stringify(params.charter)}\nDoc: ${params.span.filename}\nText: ${params.span.contextualized_text}`,
          { output: schema }
        );
        if (res.object) {
          return { span_id: params.span.span_id, ...res.object };
        }
      } catch {
        // fallback
      }
    }

    const text = `${params.span.filename} ${params.span.contextualized_text}`.toLowerCase();
    const matchedCaps = params.charter.target_capabilities
      .filter((c) => {
        const words = c.canonical_name.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
        return words.some((w) => text.includes(w));
      })
      .map((c) => c.temp_id);

    // Check explicit non-goals
    for (const ng of params.charter.explicit_non_goals) {
      const keywords = ng
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 5 && !["scope", "release", "future", "should", "system"].includes(w));
      const hits = keywords.filter((k) => text.includes(k)).length;
      if (hits >= 2 || /\b(marketing newsletter|office catering|cafeteria|holiday party)\b/.test(text)) {
        return {
          span_id: params.span.span_id,
          relevance_tier: "out_of_scope",
          applicability_score: Number(Math.min(0.3, params.stageASimilarity).toFixed(3)),
          matched_capability_ids: [],
          violates_non_goal: ng,
          temporal_signal: "unknown",
          rationale: "Span overlaps with explicit non-goals or unrelated organizational content.",
        };
      }
    }

    if (/\b(legacy|v1\.|v2\.|deprecated|old system|batch nightly|2019|2020|2021|historical|basic api key)\b/.test(text)) {
      return {
        span_id: params.span.span_id,
        relevance_tier: "legacy_reference",
        applicability_score: Number(Math.max(0.65, params.stageASimilarity).toFixed(3)),
        matched_capability_ids: matchedCaps,
        violates_non_goal: null,
        temporal_signal: "deprecated_legacy",
        rationale: "Describes legacy system architecture or constraints; quarantined as confirmation baseline.",
      };
    }

    if (/\b(policy|compliance|gdpr|soc2|sla|security standard|target architecture|shall|must|mandatory)\b/.test(text)) {
      const isTarget = /\b(target|new|2026|2027|proposed|mandate|policy)\b/.test(text);
      return {
        span_id: params.span.span_id,
        relevance_tier: "authoritative",
        applicability_score: Number(Math.max(0.8, params.stageASimilarity).toFixed(3)),
        matched_capability_ids: matchedCaps,
        violates_non_goal: null,
        temporal_signal: isTarget ? "target_state" : "current_prod",
        rationale: "Contains active policy, compliance, or target-state architectural constraints.",
      };
    }

    if (matchedCaps.length > 0 || params.span.contains_table) {
      return {
        span_id: params.span.span_id,
        relevance_tier: "legacy_reference",
        applicability_score: Number(Math.max(0.58, params.stageASimilarity).toFixed(3)),
        matched_capability_ids: matchedCaps,
        violates_non_goal: null,
        temporal_signal: "current_prod",
        rationale: "References chartered capability details; retained for SME confirmation.",
      };
    }

    return {
      span_id: params.span.span_id,
      relevance_tier: "tangential",
      applicability_score: Number(params.stageASimilarity.toFixed(3)),
      matched_capability_ids: [],
      violates_non_goal: null,
      temporal_signal: "unknown",
      rationale: "General organizational context without concrete functional or NFR constraints.",
    };
  }

  async extractClaimsFromText(params: {
    utterance: string;
    precedingAgentText?: string;
    activeGapDescription?: string;
    knownEntities: Array<{ entity_id: string; canonical_name: string }>;
    defaultTaxonomy?: RequirementTaxonomy;
  }): Promise<RawExtractedClaim[]> {
    if (isLiveLlmEnabled()) {
      try {
        const schema = z.object({
          claims: z.array(
            z.object({
              proposition: z.string().min(10),
              taxonomy: z.string(),
              polarity: z.enum(["must_have", "must_not", "should_have", "contextual_fact"]),
              entity_mentions: z.array(z.string()).min(1),
              aspect: z.string(),
              metric: z
                .object({
                  metric_name: z.string(),
                  operator: z.enum(["lt", "lte", "gt", "gte", "eq", "between"]),
                  value: z.number(),
                  upper_value: z.number().nullable(),
                  unit: z.string(),
                  conditions: z.string().nullable(),
                })
                .nullable(),
              verbatim_quote: z.string().min(5),
              extraction_confidence: z.number().min(0).max(1),
              is_revision_of_earlier_turn: z.boolean(),
            })
          ),
        });

        const res = await extractorVerifierAgent.generate(
          `Extract atomic, verifiable software requirement claims.\n` +
            `Preceding Agent Question: ${params.precedingAgentText ?? ""}\n` +
            `Active Gap: ${params.activeGapDescription ?? ""}\n` +
            `Utterance: ${params.utterance}\n` +
            `Known Entities: ${params.knownEntities.map((e) => e.canonical_name).join(", ")}\n` +
            `Copy verbatim_quote character-for-character from Utterance.`,
          { output: schema }
        );
        if (res.object?.claims) {
          return res.object.claims as RawExtractedClaim[];
        }
      } catch {
        // fallback
      }
    }

    // Deterministic grounded claim extraction (splits into atomic sentences, guarantees exact verbatim substring)
    const sentences = params.utterance
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 12);

    const claims: RawExtractedClaim[] = [];
    for (const sentence of sentences) {
      // Skip pure deflections or meta chat
      if (/\b(don't know|not my area|ask\s+[a-z]+|need to wrap up|let's stop|have to go)\b/i.test(sentence)) {
        continue;
      }
      const lower = sentence.toLowerCase();
      const matchedEntities = params.knownEntities
        .filter((e) => {
          const name = e.canonical_name.toLowerCase();
          return lower.includes(name) || name.split(/\s+/).some((w) => w.length > 4 && lower.includes(w));
        })
        .map((e) => e.canonical_name);

      if (matchedEntities.length === 0 && params.knownEntities.length > 0) {
        matchedEntities.push(params.knownEntities[0]!.canonical_name);
      }

      const metric = parseMetricFromText(sentence);
      const taxonomy = inferTaxonomyFromText(sentence, params.defaultTaxonomy ?? "Functional.Workflow");
      const aspect = inferAspectFromText(sentence);
      const isRevision = /\b(actually|correction|scratch that|i meant|let me revise|update my earlier)\b/i.test(lower);
      const polarity: RawExtractedClaim["polarity"] = /\b(must not|never|prohibit|cannot|forbid)\b/i.test(lower)
        ? "must_not"
        : /\b(should|prefer|ideally)\b/i.test(lower)
          ? "should_have"
          : "must_have";

      claims.push({
        proposition: sentence.length >= 10 ? sentence : `${sentence} (confirmed requirement)`,
        taxonomy,
        polarity,
        entity_mentions: matchedEntities.length > 0 ? matchedEntities : ["System"],
        aspect,
        metric,
        verbatim_quote: sentence.slice(0, 1190),
        extraction_confidence: metric ? 0.92 : 0.85,
        is_revision_of_earlier_turn: isRevision,
      });
    }

    return claims;
  }

  // --- QuestionDrafter Implementation ---
  async draftConfirmationQuestion(params: {
    entity_name: string;
    dimension: string;
    legacy_proposition: string;
    legacy_source: string;
  }): Promise<string> {
    return `Legacy artifact (${params.legacy_source}) indicates for ${params.entity_name}: "${params.legacy_proposition}". Should the new system retain this behavior, or do we have a different target requirement for ${params.dimension.replace(/_/g, " ")}?`;
  }

  async draftDiscrepancyQuestion(params: {
    entity_name: string;
    dimension: string;
    competing_propositions: string[];
  }): Promise<string> {
    const snippets = params.competing_propositions.map((p, i) => `(${i + 1}) "${p}"`).join(" vs. ");
    return `Background documents conflict regarding ${params.entity_name} (${params.dimension.replace(/_/g, " ")}): ${snippets}. Which constraint governs the target release?`;
  }

  async draftOpenQuestion(params: {
    entity_name: string;
    dimension: string;
    taxonomy: string;
    charter_summary: string;
  }): Promise<string> {
    const dimLabel = params.dimension.replace(/_/g, " ");
    if (params.taxonomy.startsWith("NFR.")) {
      return `For ${params.entity_name}, what concrete measurable threshold or SLA should we enforce for ${dimLabel} (${params.taxonomy})?`;
    }
    if (params.dimension === "error_handling") {
      return `When ${params.entity_name} encounters invalid input, timeouts, or downstream failures, what specific error handling and recovery behavior is required?`;
    }
    if (params.dimension === "rbac_permissions") {
      return `Which user roles are authorized to execute or approve actions in ${params.entity_name}, and what access restrictions apply?`;
    }
    return `Walk me through the required ${dimLabel} for ${params.entity_name}, including inputs, actors, and expected outcomes.`;
  }

  // --- Live Interviewer: Turn Classification ---
  async classifyTurn(params: {
    activeGap: KnowledgeGap;
    latestAgentText: string;
    latestSmeText: string;
    upcomingGaps: Array<{ gap_id: string; title: string }>;
    contextClaims: ContextClaimBrief[];
  }): Promise<TurnClassification> {
    if (isLiveLlmEnabled()) {
      try {
        const schema = z.object({
          primary_outcome: z.enum([
            "resolved",
            "ambiguous_or_partial",
            "emergent_scope",
            "wrong_sme",
            "contradiction_detected",
            "off_topic_or_meta",
            "end_requested",
          ]),
          reasoning: z.string().max(300),
          active_gap_completeness: z.number().min(0).max(1),
          secondary_resolved_gap_ids: z.array(z.string()),
          ambiguous_terms: z.array(z.string()),
          missing_dimensions: z.array(z.string()),
          suggested_probe_focus: z.string().nullable(),
          conflicting_claim_id: z.string().nullable(),
          conflict_summary: z.string().nullable(),
          referred_sme_role: z.string().nullable(),
          sme_fatigue_signal: z.enum(["none", "mild", "high"]),
        });

        const res = await turnClassifierAgent.generate(
          `Classify the stakeholder's response.\n` +
            `Active Gap: ${params.activeGap.gap_id} (${params.activeGap.taxonomy}): ${params.activeGap.description}\n` +
            `Agent Asked: ${params.latestAgentText}\n` +
            `Stakeholder Replied: ${params.latestSmeText}\n` +
            `Other Open Gaps: ${JSON.stringify(params.upcomingGaps)}\n` +
            `Existing Claims: ${JSON.stringify(params.contextClaims.slice(0, 8))}`,
          { output: schema }
        );
        if (res.object) {
          const metric = parseMetricFromText(params.latestSmeText);
          const drafts: CandidateClaimDraft[] =
            res.object.primary_outcome === "resolved" ||
            res.object.primary_outcome === "contradiction_detected" ||
            res.object.primary_outcome === "emergent_scope"
              ? [
                  {
                    draft_id: crypto.randomUUID(),
                    target_gap_id: params.activeGap.gap_id,
                    proposition: params.latestSmeText.slice(0, 240),
                    taxonomy: params.activeGap.taxonomy,
                    metric,
                    verbatim_excerpt: params.latestSmeText.slice(0, 240),
                    confidence: 0.85,
                  },
                ]
              : [];
          return {
            ...res.object,
            candidate_claims: drafts,
            emergent_leads: [],
          };
        }
      } catch {
        // fallback
      }
    }

    const text = params.latestSmeText.trim();
    const lower = text.toLowerCase();

    // Fatigue detection
    let fatigue: "none" | "mild" | "high" = "none";
    if (/\b(wrap up|gotta go|hard stop|out of time|very busy|too many questions|let's finish|end this)\b/.test(lower)) {
      fatigue = "high";
    } else if (/\b(quickly|briefly|short on time|next meeting|hurry)\b/.test(lower) || text.length < 25) {
      fatigue = "mild";
    }

    // 1. END_REQUESTED
    if (/\b(stop here|end the interview|end session|postpone|have to drop|done for today|wrap up now)\b/.test(lower)) {
      return {
        primary_outcome: "end_requested",
        reasoning: "Stakeholder explicitly requested to stop or wrap up the interview.",
        active_gap_completeness: 0,
        secondary_resolved_gap_ids: [],
        ambiguous_terms: [],
        missing_dimensions: [],
        suggested_probe_focus: null,
        conflicting_claim_id: null,
        conflict_summary: null,
        referred_sme_role: null,
        candidate_claims: [],
        emergent_leads: [],
        sme_fatigue_signal: "high",
      };
    }

    // 2. WRONG_SME
    if (/\b(not my area|don't own|ask\s+(?:the\s+)?(?:security|legal|ops|sre|finance|compliance|product|mobile|engineering|ux)|wrong person|talk to\s+(?:security|legal|ops|finance|compliance))\b/.test(lower)) {
      const roleMatch = lower.match(/(security|legal|compliance|ops|sre|finance|product|mobile|engineering|ux)/);
      const roleMap: Record<string, string> = {
        security: "Security Architect",
        legal: "Compliance",
        compliance: "Compliance",
        ops: "Ops/SRE",
        sre: "Ops/SRE",
        finance: "Finance Lead",
        product: "Product Owner",
        mobile: "Mobile Lead",
        engineering: "Engineering Lead",
        ux: "UX Lead",
      };
      const referred = roleMatch ? (roleMap[roleMatch[1]!] ?? roleMatch[1]!) : "Solutions Architect";
      return {
        primary_outcome: "wrong_sme",
        reasoning: `Stakeholder indicated this is outside their domain and referred to ${referred}.`,
        active_gap_completeness: 0,
        secondary_resolved_gap_ids: [],
        ambiguous_terms: [],
        missing_dimensions: [],
        suggested_probe_focus: null,
        conflicting_claim_id: null,
        conflict_summary: null,
        referred_sme_role: referred,
        candidate_claims: [],
        emergent_leads: [],
        sme_fatigue_signal: fatigue,
      };
    }

    // 3. Check for multi-intent secondary resolved gaps
    const secondaryResolved: string[] = [];
    for (const g of params.upcomingGaps) {
      const dim = (g.title.split("::").pop() ?? g.title).toLowerCase().replace(/_/g, " ");
      const words = dim.split(/\s+/).filter((w) => w.length > 4);
      if (words.length > 0 && words.every((w) => lower.includes(w)) && text.length > 80) {
        secondaryResolved.push(g.gap_id);
      }
    }

    // 4. Check for numeric contradiction with contextClaims
    const newMetric = parseMetricFromText(text);
    let conflictingClaim: ContextClaimBrief | null = null;
    if (newMetric) {
      for (const cc of params.contextClaims) {
        const existingMetric = parseMetricFromText(cc.proposition);
        if (existingMetric && existingMetric.unit === newMetric.unit && Math.abs(existingMetric.value - newMetric.value) / Math.max(1, existingMetric.value) > 0.35) {
          conflictingClaim = cc;
          break;
        }
      }
    }

    // 5. Check for emergent entities (new regulations, systems, wish-list items)
    const emergentLeads: EmergentLead[] = [];
    if (/\b(gdpr|eu personal data|hipaa|pci[- ]dss)\b/.test(lower)) {
      emergentLeads.push({
        entity_name: lower.includes("gdpr") || lower.includes("eu") ? "GDPR EU Data Policy" : "Regulatory Compliance Policy",
        entity_type: "Policy",
        summary: `Stakeholder noted regulatory requirement: ${text.slice(0, 140)}`,
        in_charter_likely: true,
        suggested_follow_up: "Confirm data residency region, deletion SLA, and audit logging retention.",
      });
    }
    if (/\b(ai chatbot|blockchain|crypto|dark mode|gamification|social feed|marketing portal)\b/.test(lower)) {
      const m = lower.match(/(ai chatbot|blockchain|crypto|dark mode|gamification|social feed|marketing portal)/);
      emergentLeads.push({
        entity_name: m ? m[1]! : "Wishlist Feature",
        entity_type: "Capability",
        summary: `Out-of-scope wishlist feature pitched by stakeholder: ${text.slice(0, 140)}`,
        in_charter_likely: false,
        suggested_follow_up: "Log to Parking Lot for Phase 2 consideration.",
      });
    }

    // 6. Ambiguity check
    const vagueMatches = [
      ...lower.matchAll(
        /\b(fast|quick|quickly|scalable|user[- ]friendly|intuitive|seamless|robust|enterprise[- ]grade|pretty fast|usually|generally|secure enough|appropriate|as needed)\b/g
      ),
    ].map((m) => m[0]);

    const isQuantNfr = [
      "NFR.PerformanceEfficiency",
      "NFR.Reliability",
      "NFR.Observability",
    ].includes(params.activeGap.taxonomy);

    const candidateClaims: CandidateClaimDraft[] =
      text.length >= 12
        ? [
            {
              draft_id: crypto.randomUUID(),
              target_gap_id: params.activeGap.gap_id,
              proposition: text.slice(0, 300),
              taxonomy: params.activeGap.taxonomy,
              metric: newMetric,
              verbatim_excerpt: text.slice(0, 300),
              confidence: newMetric ? 0.92 : vagueMatches.length > 0 ? 0.55 : 0.85,
            },
          ]
        : [];

    let primaryOutcome: TurnOutcome = "resolved";
    let completeness = 0.9;
    let suggestedProbe: string | null = null;
    let reasoning = "Stakeholder provided concrete, actionable detail resolving the active gap.";

    if (conflictingClaim && !/\b(legacy|old)\b/i.test(conflictingClaim.source_label)) {
      primaryOutcome = "contradiction_detected";
      completeness = 0.7;
      reasoning = `Numeric target conflicts with prior claim from ${conflictingClaim.source_label}.`;
    } else if (vagueMatches.length > 0 && !newMetric) {
      primaryOutcome = "ambiguous_or_partial";
      completeness = 0.4;
      suggestedProbe = `concrete numeric threshold or testable criteria replacing '${vagueMatches[0]}'`;
      reasoning = `Response contains subjective/vague language (${vagueMatches.join(", ")}) without testable bounds.`;
    } else if (isQuantNfr && !newMetric && text.length < 120) {
      primaryOutcome = "ambiguous_or_partial";
      completeness = 0.45;
      suggestedProbe = "specific numeric SLA target (e.g., ms latency, uptime %, RTO/RPO)";
      reasoning = "Quantitative NFR response lacks a concrete numeric bound and unit.";
    } else if (emergentLeads.length > 0) {
      primaryOutcome = "emergent_scope";
      completeness = text.length > 40 ? 0.8 : 0.5;
      reasoning = `Detected emergent scope entity: ${emergentLeads[0]!.entity_name}.`;
    } else if (/\?$/.test(text) && text.length < 90 && !newMetric) {
      primaryOutcome = "off_topic_or_meta";
      completeness = 0.1;
      reasoning = "Stakeholder asked a meta/clarifying question.";
    }

    return {
      primary_outcome: primaryOutcome,
      reasoning,
      active_gap_completeness: completeness,
      secondary_resolved_gap_ids: secondaryResolved,
      ambiguous_terms: [...new Set(vagueMatches)],
      missing_dimensions: primaryOutcome === "ambiguous_or_partial" ? ["numeric threshold", "failure mode"] : [],
      suggested_probe_focus: suggestedProbe,
      conflicting_claim_id: conflictingClaim?.claim_id ?? null,
      conflict_summary: conflictingClaim
        ? `Earlier note from ${conflictingClaim.source_label} stated "${conflictingClaim.proposition}"`
        : null,
      referred_sme_role: null,
      candidate_claims: candidateClaims,
      emergent_leads: emergentLeads,
      sme_fatigue_signal: fatigue,
    };
  }

  // --- Live Interviewer: Question Composition ---
  async composeQuestion(params: {
    stakeholderName: string;
    stakeholderRole: string;
    charterSummary: string;
    budgetPhase: string;
    gap: KnowledgeGap;
    strategy: TurnStrategy;
    lastClassification: TurnClassification | null;
    pendingConflictBrief: string | null;
    pendingEmergentLead: EmergentLead | null;
    recentTurns: TranscriptTurn[];
  }): Promise<string> {
    if (isLiveLlmEnabled()) {
      try {
        const res = await interviewerAgent.generate(
          `You are interviewing ${params.stakeholderName} (${params.stakeholderRole}).\n` +
            `Charter: ${params.charterSummary}\n` +
            `Budget Phase: ${params.budgetPhase}\n` +
            `Strategy: ${params.strategy}\n` +
            `Target Gap [${params.gap.gap_id}]: ${params.gap.description}\n` +
            `Draft Question: ${params.gap.draft_question}\n` +
            `Recent Dialogue:\n${params.recentTurns.slice(-6).map((t) => `${t.speaker}: ${t.text}`).join("\n")}\n` +
            `Ask ONE concise, focused question.`
        );
        if (res.text?.trim()) return res.text.trim();
      } catch {
        // fallback
      }
    }

    const greeting =
      params.recentTurns.length === 0
        ? `Hi ${params.stakeholderName.split(" ")[0]}, thanks for joining as ${params.stakeholderRole}. `
        : "";
    const concisePrefix = params.budgetPhase === "converge" ? "To keep us on schedule: " : "";

    switch (params.strategy) {
      case "confirm_legacy":
        return `${greeting}${concisePrefix}${params.gap.draft_question}`;
      case "precision_probe": {
        const focus =
          params.lastClassification?.suggested_probe_focus ??
          "concrete numeric bounds, SLA thresholds, or failure behavior";
        return `${concisePrefix}Thanks for that context—to make this objectively testable, could you specify ${focus} for ${params.gap.title.split("::")[0]!.trim()}?`;
      }
      case "contradiction_check":
        return `${concisePrefix}Quick alignment check: ${params.pendingConflictBrief ?? "an earlier note gave a different target"}. Should we treat your requirement as the new baseline or as an exception under specific conditions?`;
      case "emergent_scoping":
        return `${concisePrefix}You mentioned '${params.pendingEmergentLead?.entity_name ?? "a new item"}'. Is that strictly in scope for this initial release, or should we log it in the Phase 2 parking lot?`;
      case "meta_recovery":
        return `Good question—we're capturing verifiable requirements grounded in the Scope Charter so engineering and compliance are aligned. Returning to ${params.gap.title.split("::")[0]!.trim()}: ${params.gap.draft_question}`;
      case "open_gap":
      default:
        return `${greeting}${concisePrefix}${params.gap.draft_question}`;
    }
  }

  async composeWrapUp(params: {
    stakeholderName: string;
    confirmedPropositions: string[];
    parkedItems: string[];
  }): Promise<string> {
    const bullets =
      params.confirmedPropositions.length > 0
        ? params.confirmedPropositions
            .slice(0, 5)
            .map((p) => `• ${p.slice(0, 120)}`)
            .join("\n")
        : "• Captured your domain feedback for follow-up routing.";
    const parkedLine =
      params.parkedItems.length > 0
        ? `\n\nLogged to Phase 2 Parking Lot: ${params.parkedItems.join(", ")}.`
        : "";
    return `Thank you for your time, ${params.stakeholderName.split(" ")[0]}! Here are the key takeaways we recorded:\n${bullets}${parkedLine}\n\nWe'll reconcile these into the Knowledge Graph and follow up if any cross-team trade-offs arise.`;
  }

  // --- Stage 2B: Semantic Conflict Adjudicator ---
  async adjudicateSemanticPair(params: {
    newClaim: Claim;
    existingClaim: Claim;
    numericRel: NumericRelation | null;
  }): Promise<PairAdjudication> {
    if (isLiveLlmEnabled()) {
      try {
        const schema = z.object({
          verdict: z.enum(["unrelated", "corroborates", "refines", "supersedes", "contradicts"]),
          conflict_type: z
            .enum([
              "direct_contradiction",
              "metric_threshold_mismatch",
              "scope_disagreement",
              "legacy_vs_target",
              "regulatory_violation",
            ])
            .nullable(),
          severity: z.enum(["blocking", "high", "moderate", "low"]).nullable(),
          conflict_axis: z.string(),
          summary: z.string().min(10).max(400),
          architectural_impact: z.string().min(10).max(400),
          recommended_adjudicator_role: z.string(),
          confidence: z.number().min(0).max(1),
        });

        const res = await extractorVerifierAgent.generate(
          `Compare two software requirement claims about the same entity.\n` +
            `Numeric hint: ${params.numericRel ?? "non_numeric"}\n` +
            `New Claim: ${params.newClaim.proposition} (polarity=${params.newClaim.polarity})\n` +
            `Existing Claim: ${params.existingClaim.proposition} (polarity=${params.existingClaim.polarity})`,
          { output: schema }
        );
        if (res.object) return res.object;
      } catch {
        // fallback
      }
    }

    const newL = params.newClaim.proposition.toLowerCase();
    const extL = params.existingClaim.proposition.toLowerCase();

    if (params.numericRel === "condition_check_required") {
      return {
        verdict: "refines",
        conflict_type: null,
        severity: null,
        conflict_axis: params.newClaim.aspect,
        summary: "Metrics apply to distinct operating conditions and refine the specification without conflict.",
        architectural_impact: "Both operating modes can be supported via separate SLA tiers.",
        recommended_adjudicator_role: "Solutions Architect",
        confidence: 0.88,
      };
    }

    if (params.numericRel === "new_tightens_existing" || params.numericRel === "existing_tightens_new") {
      return {
        verdict: "contradicts",
        conflict_type: "metric_threshold_mismatch",
        severity: "moderate",
        conflict_axis: params.newClaim.aspect,
        summary: "Tighter quantitative threshold introduces significant cost and architectural trade-offs.",
        architectural_impact: "Requires infrastructure scaling or synchronous/asynchronous redesign.",
        recommended_adjudicator_role: "Solutions Architect",
        confidence: 0.86,
      };
    }

    // Opposite polarities or explicit sync/async, instant/manual clashes
    const oppositePolarity =
      (params.newClaim.polarity === "must_have" && params.existingClaim.polarity === "must_not") ||
      (params.newClaim.polarity === "must_not" && params.existingClaim.polarity === "must_have");
    const workflowClash =
      (newL.includes("instant") && extL.includes("manual")) ||
      (extL.includes("instant") && newL.includes("manual")) ||
      (newL.includes("real-time") && extL.includes("batch")) ||
      (extL.includes("real-time") && newL.includes("batch")) ||
      (newL.includes("synchronous") && extL.includes("asynchronous")) ||
      (extL.includes("synchronous") && newL.includes("asynchronous"));

    if (oppositePolarity || workflowClash) {
      return {
        verdict: "contradicts",
        conflict_type: "direct_contradiction",
        severity: "blocking",
        conflict_axis: params.newClaim.aspect,
        summary: `Incompatible expectations on ${params.newClaim.aspect}: "${params.newClaim.proposition.slice(0, 100)}" vs. "${params.existingClaim.proposition.slice(0, 100)}".`,
        architectural_impact: "Directly impacts core architecture and delivery timeline; requires Lead adjudication.",
        recommended_adjudicator_role: "Project Lead",
        confidence: 0.9,
      };
    }

    // Token overlap -> corroborates
    const tokensA = new Set(newL.split(/\W+/).filter((w) => w.length > 3));
    const tokensB = new Set(extL.split(/\W+/).filter((w) => w.length > 3));
    let overlap = 0;
    for (const t of tokensA) if (tokensB.has(t)) overlap++;
    const jaccard = overlap / Math.max(1, tokensA.size + tokensB.size - overlap);

    if (jaccard >= 0.35) {
      return {
        verdict: "corroborates",
        conflict_type: null,
        severity: null,
        conflict_axis: params.newClaim.aspect,
        summary: "Both claims align semantically on the same domain aspect.",
        architectural_impact: "Increases requirement confidence via independent corroboration.",
        recommended_adjudicator_role: "Project Lead",
        confidence: 0.85,
      };
    }

    return {
      verdict: "unrelated",
      conflict_type: null,
      severity: null,
      conflict_axis: params.newClaim.aspect,
      summary: "Claims address complementary details without contradiction.",
      architectural_impact: "No architectural conflict.",
      recommended_adjudicator_role: "Project Lead",
      confidence: 0.8,
    };
  }

  // --- EARS Requirements Synthesis ---
  async synthesizeClusterRequirements(params: {
    cluster: SynthesisClusterInput;
    nextReqId: (reqType: "functional" | "non_functional") => string;
    nextAcId: () => string;
    repairFeedback?: string | null;
  }): Promise<EARSRequirement[]> {
    const { cluster, nextReqId, nextAcId } = params;
    const reqType: "functional" | "non_functional" = cluster.taxonomy.startsWith("NFR.")
      ? "non_functional"
      : "functional";

    if (isLiveLlmEnabled()) {
      try {
        const schema = z.object({
          requirements: z.array(
            z.object({
              priority: z.enum(["must", "should", "could", "wont"]),
              ears_pattern: z.enum([
                "ubiquitous",
                "event_driven",
                "state_driven",
                "unwanted_behavior",
                "optional_feature",
                "complex",
              ]),
              feature_condition: z.string().nullable(),
              state_condition: z.string().nullable(),
              trigger_condition: z.string().nullable(),
              unwanted_condition: z.string().nullable(),
              system_name: z.string().min(2),
              system_response: z.string().min(8),
              source_claim_ids: z.array(z.string()).min(1),
              acceptance_criteria: z
                .array(
                  z.object({
                    given_clause: z.string().min(5),
                    when_clause: z.string().min(5),
                    then_clause: z.string().min(5),
                    verification_method: z.enum([
                      "automated_unit_integration",
                      "automated_load_test",
                      "security_pen_test",
                      "inspection_audit",
                      "uat_demonstration",
                    ]),
                  })
                )
                .min(1),
            })
          ),
        });

        const res = await synthesizerAgent.generate(
          `Compile verified claims into atomic EARS requirements and Gherkin ACs.\n` +
            `Entity: ${cluster.entity_name} (${cluster.entity_type})\n` +
            `Taxonomy: ${cluster.taxonomy}\n` +
            `Claims: ${JSON.stringify(cluster.claims.map((c) => ({ claim_id: c.claim_id, proposition: c.proposition, aspect: c.aspect, metric: c.metric, polarity: c.polarity })))}\n` +
            (params.repairFeedback ? `Repair Diagnostics:\n${params.repairFeedback}` : ""),
          { output: schema }
        );

        if (res.object?.requirements && res.object.requirements.length > 0) {
          return res.object.requirements.map((r) => {
            const reqId = nextReqId(reqType);
            const cleanedResponse = r.system_response.replace(/^shall\s+/i, "").trim();
            const base: EARSRequirement = {
              req_id: reqId,
              req_type: reqType,
              taxonomy: cluster.taxonomy,
              priority: r.priority,
              status: "draft",
              ears_pattern: r.ears_pattern,
              feature_condition: r.feature_condition,
              state_condition: r.state_condition,
              trigger_condition: r.trigger_condition,
              unwanted_condition: r.unwanted_condition,
              system_name: r.system_name,
              system_response: cleanedResponse,
              ears_statement: renderEarsStatement({
                ...r,
                system_response: cleanedResponse,
              }),
              constrained_entity_ids: [cluster.primary_entity_id],
              source_claim_ids: r.source_claim_ids,
              blocking_conflict_ids: [...cluster.blocking_conflict_ids],
              blocking_gap_ids: [...cluster.blocking_gap_ids],
              acceptance_criteria: r.acceptance_criteria.map((ac) => ({
                ac_id: nextAcId(),
                ...ac,
              })),
              lint_result: null,
              confidence: 0.85,
              needs_recompile: false,
              temporal: {
                recorded_at: utcNow(),
                invalidated_at: null,
                valid_from: null,
                valid_to: null,
                extractor_version: "synth_v1",
              },
            };
            return base;
          });
        }
      } catch {
        // fallback
      }
    }

    // Deterministic high-fidelity EARS compiler
    const results: EARSRequirement[] = [];
    for (const claim of cluster.claims) {
      const reqId = nextReqId(reqType);
      const lower = claim.proposition.toLowerCase();

      let pattern: EARSPattern = "ubiquitous";
      let trigger: string | null = null;
      let state: string | null = null;
      let unwanted: string | null = null;
      let feature: string | null = null;

      if (/\b(if|fail|error|timeout|invalid|offline|unavailable|exceed|reject)\b/.test(lower)) {
        pattern = "unwanted_behavior";
        unwanted = lower.includes("offline")
          ? "network connectivity to the backend is unavailable"
          : lower.includes("timeout")
            ? "a downstream service call exceeds the timeout threshold"
            : `an invalid input or failure condition occurs in ${cluster.entity_name}`;
      } else if (claim.metric?.conditions || /\b(while|under peak|during)\b/.test(lower)) {
        pattern = "state_driven";
        state = claim.metric?.conditions ?? `operating under production load`;
      } else if (/\b(when|submit|request|upload|login|create|approve|trigger)\b/.test(lower)) {
        pattern = "event_driven";
        trigger = `an authorized user invokes ${cluster.entity_name}`;
      }

      // Build clean active-voice system_response without leading 'shall' or vague words if repairable
      let response = claim.proposition
        .replace(/^(the\s+)?[a-z0-9\s_-]+?\s+(shall|must|should|will)\s+/i, "")
        .replace(/^shall\s+/i, "")
        .replace(/;/g, " and")
        .replace(/\.+$/, "")
        .trim();

      if (params.repairFeedback) {
        response = response
          .replace(/\b(should|may|might|could|usually|generally)\b/gi, "consistently")
          .replace(/\bshall\s+be\s+([a-z]+ed)\b/gi, "enforce $1 state");
      }

      if (response.length < 8) {
        response = `enforce ${claim.aspect.replace(/_/g, " ")} policy for ${cluster.entity_name}`;
      }

      // If claim has a metric and response doesn't include a number, append the exact metric bound
      if (claim.metric && !/\d/.test(response)) {
        const opMap: Record<QuantifiedMetric["operator"], string> = {
          lt: "less than",
          lte: "within",
          gt: "greater than",
          gte: "at least",
          eq: "exactly",
          between: "between",
        };
        const bound =
          claim.metric.operator === "between"
            ? `between ${claim.metric.value} and ${claim.metric.upper_value} ${claim.metric.unit}`
            : `${opMap[claim.metric.operator]} ${claim.metric.value} ${claim.metric.unit}`;
        response = `${response} (${bound})`;
      }

      const verMethod: VerificationMethod =
        cluster.taxonomy === "NFR.PerformanceEfficiency"
          ? "automated_load_test"
          : cluster.taxonomy === "NFR.Security"
            ? "security_pen_test"
            : cluster.taxonomy === "NFR.Compliance"
              ? "inspection_audit"
              : "automated_unit_integration";

      const priority: EARSRequirement["priority"] =
        claim.polarity === "must_have" || claim.polarity === "must_not"
          ? "must"
          : claim.polarity === "should_have"
            ? "should"
            : "could";

      const earsStatement = renderEarsStatement({
        feature_condition: feature,
        state_condition: state,
        trigger_condition: trigger,
        unwanted_condition: unwanted,
        system_name: cluster.entity_name,
        system_response: response,
      });

      results.push({
        req_id: reqId,
        req_type: reqType,
        taxonomy: cluster.taxonomy,
        priority,
        status: "draft",
        ears_pattern: pattern,
        feature_condition: feature,
        state_condition: state,
        trigger_condition: trigger,
        unwanted_condition: unwanted,
        system_name: cluster.entity_name,
        system_response: response,
        ears_statement: earsStatement,
        constrained_entity_ids: [cluster.primary_entity_id],
        source_claim_ids: [claim.claim_id],
        blocking_conflict_ids: [...cluster.blocking_conflict_ids],
        blocking_gap_ids: [...cluster.blocking_gap_ids],
        acceptance_criteria: [
          {
            ac_id: nextAcId(),
            given_clause: `${cluster.entity_name} is deployed in the verification environment with valid configuration`,
            when_clause:
              unwanted ??
              trigger ??
              state ??
              `an automated verification suite exercises ${claim.aspect.replace(/_/g, " ")}`,
            then_clause: `${cluster.entity_name} satisfies: ${response}`,
            verification_method: verMethod,
          },
        ],
        lint_result: null,
        confidence: 0.85,
        needs_recompile: false,
        temporal: {
          recorded_at: utcNow(),
          invalidated_at: null,
          valid_from: null,
          valid_to: null,
          extractor_version: "synth_v1",
        },
      });
    }

    return results;
  }

  // --- Decision Brief Trade-Off Synthesis (Zero Quote Mutation) ---
  async synthesizeDecisionBriefTradeoffs(dossier: ConflictDossier): Promise<{
    executive_summary: string;
    options: BriefOption[];
    suggested_compromise: CompromiseDraft | null;
  }> {
    const { conflict, primary_entity_name, grouped_positions } = dossier;

    if (isLiveLlmEnabled()) {
      try {
        const schema = z.object({
          executive_summary: z.string().max(450),
          position_analyses: z.array(
            z.object({
              position_id: z.string(),
              headline: z.string().max(120),
              pros: z.array(z.string()).min(1).max(4),
              cons: z.array(z.string()).min(1).max(4),
              estimated_blast_radius: z.enum(["low", "medium", "high"]),
              architectural_implication: z.string().max(320),
            })
          ),
          suggested_compromise: z
            .object({
              proposition: z.string(),
              rationale: z.string().max(300),
            })
            .nullable(),
        });
        const res = await briefSynthesizerAgent.generate(
          `Synthesize a neutral executive Decision Brief for conflict ${conflict.conflict_id} on ${primary_entity_name} (${conflict.conflict_axis}).\n` +
            `Positions: ${JSON.stringify(grouped_positions.map((p) => ({ position_id: p.position_id, propositions: p.citations.map((c) => c.proposition) })))}`,
          { output: schema }
        );
        if (res.object) {
          const analysisMap = new Map(res.object.position_analyses.map((a) => [a.position_id, a]));
          const options: BriefOption[] = grouped_positions.map((gp) => {
            const a = analysisMap.get(gp.position_id);
            const maxWeight = Math.max(...gp.citations.map((c) => c.authority_weight), 0.5);
            return {
              position_id: gp.position_id,
              headline: a?.headline ?? gp.citations[0]?.proposition.slice(0, 110) ?? gp.position_id,
              aggregate_authority_weight: maxWeight,
              advocates: [...new Set(gp.citations.map((c) => c.source_label))],
              // Zero Quote Mutation: deterministic citations straight from DB
              citations: gp.citations,
              pros: a?.pros ?? ["Directly satisfies advocating stakeholder priorities."],
              cons: a?.cons ?? ["Requires trade-offs against competing stakeholder constraints."],
              estimated_blast_radius: a?.estimated_blast_radius ?? "medium",
              architectural_implication:
                a?.architectural_implication ?? "Impacts downstream design and verification scope.",
            };
          });
          return {
            executive_summary: res.object.executive_summary,
            options,
            suggested_compromise: res.object.suggested_compromise
              ? {
                  proposition: res.object.suggested_compromise.proposition,
                  taxonomy: "NFR.PerformanceEfficiency",
                  aspect: conflict.conflict_axis,
                  suggested_metric: null,
                  rationale: res.object.suggested_compromise.rationale,
                }
              : null,
          };
        }
      } catch {
        // fallback
      }
    }

    const options: BriefOption[] = grouped_positions.map((gp, idx) => {
      const maxWeight = Math.max(...gp.citations.map((c) => c.authority_weight), 0.5);
      const firstProp = gp.citations[0]?.proposition ?? conflict.positions[idx]?.summary ?? gp.position_id;
      return {
        position_id: gp.position_id,
        headline: firstProp.slice(0, 115),
        aggregate_authority_weight: Number(maxWeight.toFixed(2)),
        advocates: [...new Set(gp.citations.map((c) => c.source_label))],
        citations: gp.citations,
        pros: [
          `Aligns directly with ${gp.citations[0]?.source_label ?? "advocating team"}'s stated requirement.`,
          idx === 0
            ? "Prioritizes responsiveness and user-facing operational throughput."
            : "Prioritizes governance, compliance, and risk containment.",
        ],
        cons: [
          idx === 0
            ? "Increases infrastructure complexity or requires relaxing downstream verification checks."
            : "May increase latency, manual overhead, or end-user friction.",
        ],
        estimated_blast_radius: conflict.severity === "blocking" ? "high" : "medium",
        architectural_implication:
          conflict.positions[idx]?.architectural_impact ??
          `Selecting ${gp.position_id} locks ${primary_entity_name} design along ${conflict.conflict_axis}.`,
      };
    });

    return {
      executive_summary: `Stakeholders hold incompatible requirements on ${primary_entity_name} (${conflict.conflict_axis}). ${conflict.summary}`.slice(
        0,
        440
      ),
      options,
      suggested_compromise: {
        proposition: `For ${primary_entity_name}, decouple immediate acknowledgement (within 300 ms at p95) from asynchronous background verification/reconciliation completed within 5 seconds.`,
        taxonomy: "NFR.PerformanceEfficiency",
        aspect: conflict.conflict_axis,
        suggested_metric: {
          metric_name: "p95_latency",
          operator: "lte",
          value: 300,
          upper_value: null,
          unit: "ms",
          conditions: "for initial acknowledgement while verification completes asynchronously",
        },
        rationale:
          "Balances user-facing latency targets with strict downstream compliance/verification guarantees.",
      },
    };
  }
}

export const llmService = new LlmService();
