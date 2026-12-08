import { type Claim, type Conflict, type Stakeholder, utcNow } from "@req-elicit/shared";
import type { StateRepository } from "./db/repository.ts";
import { embedTexts } from "./engines/embeddings.ts";
import { loadAndCompileDecisionBrief } from "./mastra/workflows/adjudication.ts";
import { runStage0Pipeline } from "./mastra/workflows/stage0-ingestion.ts";
import { runProjectSynthesis } from "./mastra/workflows/synthesis.ts";

/**
 * Seeds a rich, realistic demo project ("FieldOps Order & ERP Modernization")
 * exercising every layer: Stage 0 ingestion, noisy legacy docs, Stakeholder roster,
 * Gap Ledger DAG, verified & contested Claims, active HITL Conflict + Decision Brief,
 * compiled EARS Requirements + Gherkin ACs, Parking Lot, and Convergence Scorecard.
 */
export async function seedDemoProject(repo: StateRepository): Promise<string> {
  const projectId = `PRJ-DEMO-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
  const now = utcNow();

  repo.createProject({
    project_id: projectId,
    name: "FieldOps Order & ERP Modernization",
    product_brief:
      "We are building the next-generation FieldOps platform featuring a high-throughput Order Submission API, an offline-capable Mobile Field Sync app for field technicians, and Customer Onboarding with KYC verification. The system integrates with our Enterprise ERP and handles EU customer PII under GDPR compliance. Out of scope for Release 1: custom marketing website CMS, gamification leaderboards, and legacy desktop client maintenance.",
    status: "eliciting",
    created_at: now,
    updated_at: now,
  });

  // 1. Stakeholder Roster
  const stakeholders: Stakeholder[] = [
    {
      stakeholder_id: `${projectId}:STK-PM`,
      project_id: projectId,
      name: "Jordan Avery",
      role: "Project Lead",
      department: "Program Management",
      channel_preference: "web" as const,
      domain_authority_map: { "Functional.Workflow": 0.9, "NFR.Compliance": 0.85 },
      timezone: "America/Chicago",
      can_adjudicate: true,
    },
    {
      stakeholder_id: `${projectId}:STK-PO`,
      project_id: projectId,
      name: "Priya Nair",
      role: "Product Owner",
      department: "Product",
      channel_preference: "web" as const,
      domain_authority_map: { "Functional.Workflow": 0.92, "NFR.Usability": 0.9, "NFR.PerformanceEfficiency": 0.78 },
      timezone: "America/New_York",
      can_adjudicate: false,
    },
    {
      stakeholder_id: `${projectId}:STK-SEC`,
      project_id: projectId,
      name: "Marcus Chen",
      role: "Security Architect",
      department: "InfoSec",
      channel_preference: "slack" as const,
      domain_authority_map: { "NFR.Security": 0.96, "NFR.Compliance": 0.9 },
      timezone: "America/Los_Angeles",
      can_adjudicate: false,
    },
    {
      stakeholder_id: `${projectId}:STK-ARCH`,
      project_id: projectId,
      name: "Elena Rostova",
      role: "Solutions Architect",
      department: "Engineering",
      channel_preference: "teams" as const,
      domain_authority_map: { "NFR.PerformanceEfficiency": 0.93, "Functional.Integration": 0.92, "NFR.Reliability": 0.88 },
      timezone: "Europe/London",
      can_adjudicate: true,
    },
    {
      stakeholder_id: `${projectId}:STK-SRE`,
      project_id: projectId,
      name: "Devon Brooks",
      role: "Ops/SRE",
      department: "Platform Operations",
      channel_preference: "web" as const,
      domain_authority_map: { "NFR.Reliability": 0.94, "NFR.Observability": 0.92 },
      timezone: "America/Chicago",
      can_adjudicate: false,
    },
  ];
  for (const s of stakeholders) repo.upsertStakeholder(s);

  // 2. Noisy Background Documents (Authoritative, Legacy Reference, Tangential, Out of Scope)
  const docs = [
    {
      doc_id: `${projectId}:DOC-01`,
      title: "Legacy_FieldOps_Spec_v2.1.md",
      raw_content: `# Legacy FieldOps Architecture v2.1 (2020)
## ERP Batch Schedule
| Job Name | Schedule | Auth Method | Timeout |
| --- | --- | --- | --- |
| Nightly ERP Sync | 02:00 UTC daily | Basic API Keys | 45 minutes |

Legacy mobile clients authenticate using static Basic API keys and queue work orders for nightly batch sync at 02:00 UTC.`,
    },
    {
      doc_id: `${projectId}:DOC-02`,
      title: "Enterprise_Security_Policy_2026.md",
      raw_content: `# Target Security & Compliance Policy (2026)
## Authentication & Encryption
All target-state production APIs must enforce TLS 1.3 in transit and AES-256 encryption at rest for PII data.
## GDPR Data Residency
EU personal data must remain stored within EU cloud regions and support deletion requests within 30 days.`,
    },
    {
      doc_id: `${projectId}:DOC-03`,
      title: "Company_AllHands_Cafeteria_Notes.md",
      raw_content: `# Quarterly All-Hands & Office Catering Notes
The Austin cafeteria now serves espresso starting at 8 AM. Marketing website CMS redesign is planned for next year.`,
    },
  ];

  for (const d of docs) {
    repo.upsertDocument({
      doc_id: d.doc_id,
      project_id: projectId,
      title: d.title,
      file_hash: d.doc_id,
      doc_type: "markdown",
      dominant_relevance_tier: "tangential",
      relevance_score: 0,
      raw_content: d.raw_content,
      ingested_at: now,
    });
  }

  // 3. Run Stage 0 Ingestion Pipeline
  const stage0 = await runStage0Pipeline({ repo, projectId });
  stage0.charter.approved_by_pm = true;
  repo.upsertScopeCharter(stage0.charter);

  // 4. Inject realistic interview claims (corroborated + 1 realistic cross-SME conflict)
  const orderCap =
    stage0.entities.find((e) => e.canonical_name.includes("Order Submission")) ?? stage0.entities[1]!;
  const mobileCap =
    stage0.entities.find((e) => e.canonical_name.includes("Mobile Field")) ?? stage0.entities[1]!;

  const claimAId = crypto.randomUUID();
  const claimBId = crypto.randomUUID();
  const claimAuthId = crypto.randomUUID();
  const claimErrorId = crypto.randomUUID();

  const seededClaims: Claim[] = [
    {
      claim_id: claimAId,
      proposition:
        "While operating under peak load (500 concurrent users), the Order Submission API must return a confirmation response within 200 ms at p95.",
      taxonomy: "NFR.PerformanceEfficiency",
      polarity: "must_have",
      epistemic_status: "contested",
      subject_entity_ids: [orderCap.entity_id],
      aspect: "p95_latency",
      metric: {
        metric_name: "p95_latency",
        operator: "lte",
        value: 200,
        upper_value: null,
        unit: "ms",
        conditions: "under peak load of 500 concurrent users",
      },
      in_charter_scope: true,
      supersedes_claim_id: null,
      provenance: [
        {
          source_type: "interview_turn",
          source_id: "INT-0001",
          span_or_turn_id: "TURN-PO-04",
          stakeholder_id: `${projectId}:STK-PO`,
          authority_tier: "authoritative_sme",
          authority_weight: 0.78,
          verbatim_quote:
            "Field reps will abandon checkout if it lags—Order Submission API has to respond within 200 ms at p95 under 500 concurrent users.",
          extraction_confidence: 0.95,
          recorded_at: now,
        },
      ],
      temporal: { recorded_at: now, invalidated_at: null, valid_from: null, valid_to: null, extractor_version: "v1.2" },
    },
    {
      claim_id: claimBId,
      proposition:
        "Order Submission API must perform synchronous fraud and ERP inventory validation requiring at least 1500 ms at p95 under peak load.",
      taxonomy: "NFR.PerformanceEfficiency",
      polarity: "must_have",
      epistemic_status: "contested",
      subject_entity_ids: [orderCap.entity_id],
      aspect: "p95_latency",
      metric: {
        metric_name: "p95_latency",
        operator: "gte",
        value: 1500,
        upper_value: null,
        unit: "ms",
        conditions: "under peak load of 500 concurrent users",
      },
      in_charter_scope: true,
      supersedes_claim_id: null,
      provenance: [
        {
          source_type: "interview_turn",
          source_id: "INT-0002",
          span_or_turn_id: "TURN-SEC-06",
          stakeholder_id: `${projectId}:STK-SEC`,
          authority_tier: "authoritative_sme",
          authority_weight: 0.96,
          verbatim_quote:
            "We cannot skip synchronous KYC and ERP inventory lock—that takes at least 1500 ms at p95.",
          extraction_confidence: 0.94,
          recorded_at: now,
        },
      ],
      temporal: { recorded_at: now, invalidated_at: null, valid_from: null, valid_to: null, extractor_version: "v1.2" },
    },
    {
      claim_id: claimAuthId,
      proposition:
        "Mobile Field Sync must authenticate field technicians via OAuth 2.0 PKCE with offline JWT token TTL capped at 8 hours.",
      taxonomy: "NFR.Security",
      polarity: "must_have",
      epistemic_status: "corroborated",
      subject_entity_ids: [mobileCap.entity_id],
      aspect: "authn_method",
      metric: {
        metric_name: "token_ttl",
        operator: "lte",
        value: 8,
        upper_value: null,
        unit: "hours",
        conditions: "for offline field sessions",
      },
      in_charter_scope: true,
      supersedes_claim_id: null,
      provenance: [
        {
          source_type: "interview_turn",
          source_id: "INT-0002",
          span_or_turn_id: "TURN-SEC-02",
          stakeholder_id: `${projectId}:STK-SEC`,
          authority_tier: "authoritative_sme",
          authority_weight: 0.96,
          verbatim_quote:
            "Replace legacy API keys completely with OAuth 2.0 PKCE and cap offline tokens to an 8 hour TTL.",
          extraction_confidence: 0.97,
          recorded_at: now,
        },
        {
          source_type: "interview_turn",
          source_id: "INT-0003",
          span_or_turn_id: "TURN-ARCH-03",
          stakeholder_id: `${projectId}:STK-ARCH`,
          authority_tier: "authoritative_sme",
          authority_weight: 0.93,
          verbatim_quote:
            "Agreed—OAuth 2.0 PKCE with 8-hour offline JWTs matches our mobile shift duration.",
          extraction_confidence: 0.93,
          recorded_at: now,
        },
      ],
      temporal: { recorded_at: now, invalidated_at: null, valid_from: null, valid_to: null, extractor_version: "v1.2" },
    },
    {
      claim_id: claimErrorId,
      proposition:
        "If the Enterprise ERP is unreachable during order submission, Order Submission API must persist the payload to a durable retry queue and return HTTP 202 with a tracking ID within 250 ms.",
      taxonomy: "Functional.Workflow",
      polarity: "must_have",
      epistemic_status: "corroborated",
      subject_entity_ids: [orderCap.entity_id],
      aspect: "error_handling",
      metric: {
        metric_name: "fallback_latency",
        operator: "lte",
        value: 250,
        upper_value: null,
        unit: "ms",
        conditions: "when ERP is unreachable",
      },
      in_charter_scope: true,
      supersedes_claim_id: null,
      provenance: [
        {
          source_type: "interview_turn",
          source_id: "INT-0003",
          span_or_turn_id: "TURN-ARCH-05",
          stakeholder_id: `${projectId}:STK-ARCH`,
          authority_tier: "authoritative_sme",
          authority_weight: 0.93,
          verbatim_quote:
            "If Enterprise ERP is down, queue the order durably and return HTTP 202 with a tracking ID within 250 ms.",
          extraction_confidence: 0.95,
          recorded_at: now,
        },
        {
          source_type: "interview_turn",
          source_id: "INT-0004",
          span_or_turn_id: "TURN-SRE-02",
          stakeholder_id: `${projectId}:STK-SRE`,
          authority_tier: "authoritative_sme",
          authority_weight: 0.94,
          verbatim_quote:
            "Confirmed—durable dead-letter/retry queue with HTTP 202 avoids cascading outages when ERP stalls.",
          extraction_confidence: 0.92,
          recorded_at: now,
        },
      ],
      temporal: { recorded_at: now, invalidated_at: null, valid_from: null, valid_to: null, extractor_version: "v1.2" },
    },
  ];

  for (const c of seededClaims) {
    const [emb] = await embedTexts([c.proposition]);
    repo.upsertClaim(projectId, c, emb ?? null);
  }

  // 5. Create Blocking Conflict + Pre-compile Decision Brief
  const conflictId = repo.nextId(projectId, "CONF", 4);
  const conflict: Conflict = {
    conflict_id: conflictId,
    conflict_type: "metric_threshold_mismatch",
    severity: "blocking",
    status: "escalated_hitl",
    revision: 1,
    affected_entity_ids: [orderCap.entity_id],
    conflict_axis: "p95_latency",
    summary:
      "Disjoint numeric bounds on 'p95_latency': Product Owner requires <= 200 ms at p95 vs Security Architect's synchronous KYC + ERP lock requiring >= 1500 ms.",
    positions: [
      {
        position_id: "POS-A",
        claim_ids: [claimAId],
        advocating_stakeholder_ids: [`${projectId}:STK-PO`],
        effective_authority_weight: 0.78,
        summary: "Return Order Submission API confirmation within 200 ms at p95 under 500 concurrent users.",
        architectural_impact: "Requires decoupling KYC/ERP checks into an asynchronous settlement pipeline.",
      },
      {
        position_id: "POS-B",
        claim_ids: [claimBId],
        advocating_stakeholder_ids: [`${projectId}:STK-SEC`],
        effective_authority_weight: 0.96,
        summary: "Execute synchronous KYC and ERP inventory validation (>= 1500 ms at p95) prior to confirmation.",
        architectural_impact: "Increases end-user wait time and requires higher API worker concurrency.",
      },
    ],
    recommended_adjudicator_role: "Project Lead",
    decision: null,
    temporal: { recorded_at: now, invalidated_at: null, valid_from: null, valid_to: null, extractor_version: "v1.0" },
  };
  repo.upsertConflict(projectId, conflict, orderCap.entity_id);
  repo.upsertEdge({
    edge_id: `CONTRADICTS:${claimAId}:${claimBId}`,
    project_id: projectId,
    source_id: claimAId,
    source_label: "Claim",
    edge_type: "CONTRADICTS",
    target_id: claimBId,
    target_label: "Claim",
    properties: { conflict_id: conflictId, contradiction_axis: "p95_latency" },
    recorded_at: now,
    invalidated_at: null,
  });

  // 6. Parking Lot item (Scope Creep Containment demo)
  repo.addParkingLotItem({
    item_id: repo.nextId(projectId, "PARK", 4),
    project_id: projectId,
    summary: "Technician Gamification Leaderboard & Badges",
    proposed_by: `${projectId}:STK-PO`,
    charter_violation_reason: "Explicitly listed as Release 1 non-goal in Scope Charter.",
    target_release: "Phase 2 / Backlog",
    created_at: now,
  });

  // 7. Compile EARS Requirements & Decision Brief
  await runProjectSynthesis({ repo, projectId });
  await loadAndCompileDecisionBrief({ repo, projectId, conflictId });

  return projectId;
}
