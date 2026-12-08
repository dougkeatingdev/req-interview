import { describe, expect, test } from "bun:test";
import {
  ClaimSchema,
  EARSRequirementSchema,
  KnowledgeGapSchema,
  QuantifiedMetricSchema,
  computeVoiScore,
  renderEarsStatement,
} from "@req-elicit/shared";
import { createApp } from "../src/app.ts";
import { StateRepository } from "../src/db/repository.ts";
import { createDatabase } from "../src/db/schema.ts";
import { evaluateConvergence } from "../src/engines/convergence.ts";
import { lintRequirement } from "../src/engines/linter.ts";
import { compareMetrics } from "../src/engines/numeric-solver.ts";
import { runBenchmarkScenario } from "../src/eval/evaluator.ts";
import { BENCHMARK_SCENARIOS } from "../src/eval/scenarios.ts";

describe("Canonical Zod Schemas & Domain Invariants", () => {
  test("QuantifiedMetric enforces 'between' upper_value > value", () => {
    expect(() =>
      QuantifiedMetricSchema.parse({
        metric_name: "latency",
        operator: "between",
        value: 500,
        upper_value: 200,
        unit: "ms",
      })
    ).toThrow();
  });

  test("Claim enforces corroboration rule (>= 2 provenance sources)", () => {
    expect(() =>
      ClaimSchema.parse({
        proposition: "Order Submission API must return within 400 ms at p95.",
        taxonomy: "NFR.PerformanceEfficiency",
        polarity: "must_have",
        epistemic_status: "corroborated",
        subject_entity_ids: ["CAP-001"],
        aspect: "p95_latency",
        provenance: [
          {
            source_type: "interview_turn",
            source_id: "INT-0001",
            span_or_turn_id: "TURN-1",
            stakeholder_id: "STK-1",
            authority_tier: "authoritative_sme",
            authority_weight: 0.9,
            verbatim_quote: "Must return within 400 ms at p95.",
            extraction_confidence: 0.95,
          },
        ],
      })
    ).toThrow(/at least 2 provenance sources/);
  });

  test("KnowledgeGap computes weighted VOI score and enforces invariants", () => {
    const voi = computeVoiScore({
      architectural_blast_radius: 0.9,
      business_risk: 0.8,
      uncertainty_level: 0.9,
      downstream_unblock_factor: 0.8,
    });
    expect(voi).toBe(0.855);

    expect(() =>
      KnowledgeGapSchema.parse({
        gap_id: "GAP-0001",
        taxonomy: "NFR.Security",
        origin: "nfr_checklist",
        title: "AuthN mechanism",
        description: "Missing auth mechanism for mobile technicians.",
        draft_question: "What auth mechanism is required?",
        voi_inputs: {
          business_risk: 0.8,
          architectural_blast_radius: 0.9,
          uncertainty_level: 0.8,
          downstream_unblock_factor: 0.5,
        },
        target_roles: ["Security Architect"],
        status: "resolved",
        resolved_by_claim_ids: [],
      })
    ).toThrow(/RESOLVED gap must link to at least one Claim ID/);
  });

  test("EARSRequirement renders deterministic EARS grammar and enforces approval gate", () => {
    const stmt = renderEarsStatement({
      state_condition: "operating under peak load (500 concurrent users)",
      system_name: "Order Submission API",
      system_response: "return a confirmation response within 400 ms at p95",
    });
    expect(stmt).toBe(
      "While operating under peak load (500 concurrent users), the Order Submission API shall return a confirmation response within 400 ms at p95."
    );

    expect(() =>
      EARSRequirementSchema.parse({
        req_id: "NFR-0001",
        req_type: "non_functional",
        taxonomy: "NFR.PerformanceEfficiency",
        priority: "must",
        status: "approved",
        ears_pattern: "state_driven",
        state_condition: "operating under peak load",
        system_name: "Order API",
        system_response: "respond within 400 ms",
        constrained_entity_ids: ["CAP-001"],
        source_claim_ids: [crypto.randomUUID()],
        acceptance_criteria: [],
        confidence: 0.9,
      })
    ).toThrow(/AcceptanceCriterion/);
  });
});

describe("Stage 2.2 Deterministic Numeric & Interval Solver", () => {
  test("Normalizes seconds vs milliseconds and detects equivalence and disjoint conflicts", () => {
    expect(
      compareMetrics(
        { metric_name: "lat", operator: "lte", value: 1, upper_value: null, unit: "s", conditions: null },
        { metric_name: "lat", operator: "lte", value: 1000, upper_value: null, unit: "ms", conditions: null }
      )
    ).toBe("equivalent");

    expect(
      compareMetrics(
        { metric_name: "lat", operator: "lte", value: 200, upper_value: null, unit: "ms", conditions: null },
        { metric_name: "lat", operator: "gte", value: 1500, upper_value: null, unit: "ms", conditions: null }
      )
    ).toBe("disjoint_conflict");

    expect(
      compareMetrics(
        { metric_name: "lat", operator: "lte", value: 200, upper_value: null, unit: "ms", conditions: "peak load" },
        { metric_name: "lat", operator: "gte", value: 1500, upper_value: null, unit: "ms", conditions: "nightly batch" }
      )
    ).toBe("condition_check_required");
  });
});

describe("Deterministic ISO/IEC/IEEE 29148 Ambiguity Linter", () => {
  test("Flags vague modifiers and unquantified NFRs as REQUIRES_SME_INPUT", () => {
    const report = lintRequirement(
      {
        req_type: "non_functional",
        taxonomy: "NFR.PerformanceEfficiency",
        ears_statement: "The Order API shall respond fast and remain scalable.",
        system_name: "Order API",
        system_response: "respond fast and remain scalable",
        feature_condition: null,
        state_condition: null,
        trigger_condition: null,
        unwanted_condition: null,
        acceptance_criteria: [],
      },
      false
    );
    expect(report.result.passed).toBe(false);
    expect(report.needs_sme_input).toBe(true);
    expect(report.violations.some((v) => v.rule_id === "L01_VAGUE_MODIFIER")).toBe(true);
    expect(report.violations.some((v) => v.rule_id === "L05_UNQUANTIFIED_NFR")).toBe(true);
  });

  test("Passes quantified, active-voice EARS statement with automated_load_test AC", () => {
    const report = lintRequirement(
      {
        req_type: "non_functional",
        taxonomy: "NFR.PerformanceEfficiency",
        ears_statement:
          "While operating under peak load (500 concurrent users), the Order Submission API shall return a confirmation response within 400 ms at p95.",
        system_name: "Order Submission API",
        system_response: "return a confirmation response within 400 ms at p95",
        feature_condition: null,
        state_condition: "operating under peak load (500 concurrent users)",
        trigger_condition: null,
        unwanted_condition: null,
        acceptance_criteria: [
          {
            ac_id: "AC-0001",
            given_clause: "Order API under 500 concurrent virtual users",
            when_clause: "Load test executes for 10 minutes",
            then_clause: "p95 latency remains <= 400 ms",
            verification_method: "automated_load_test",
          },
        ],
      },
      true
    );
    expect(report.result.passed).toBe(true);
    expect(report.result.is_testable).toBe(true);
  });
});

describe("6-Gate Convergence Evaluator", () => {
  test("Routes straight to HITL_ADJUDICATION_REQUIRED when only G3 fails", () => {
    const report = evaluateConvergence({
      graphStats: {
        total_core_caps: 2,
        covered_happy_caps: 2,
        covered_error_caps: 2,
        open_blocking_conflicts: 1,
        open_high_conflicts: 0,
        total_reqs: 5,
        testable_reqs: 5,
        total_must_reqs: 4,
        corroborated_must_reqs: 4,
        unverified_only_reqs: 0,
        open_high_voi_gaps: 0,
        covered_or_waived_nfrs: new Set(["NFR.PerformanceEfficiency", "NFR.Security"]),
        recent_claims_per_turn: null,
      },
      applicableNfrs: new Set(["NFR.PerformanceEfficiency", "NFR.Security"]),
    });
    expect(report.decision).toBe("hitl_adjudication_required");
  });
});

describe("End-to-End Hono API + Mastra Workflows", () => {
  test("Full lifecycle: Seed -> Adaptive Interview -> Conflict Adjudication -> Synthesis -> RTM Export", async () => {
    const db = createDatabase(":memory:");
    const repo = new StateRepository(db);
    const app = createApp(repo);

    // 1. Seed demo project
    const seedRes = await app.request("/api/projects/seed-demo", { method: "POST" });
    expect(seedRes.status).toBe(201);
    const { project_id: projectId } = (await seedRes.json()) as { project_id: string };

    // 2. Start adaptive interview with Product Owner
    const stkRes = await app.request(`/api/projects/${projectId}/stakeholders`);
    const { stakeholders } = (await stkRes.json()) as { stakeholders: Array<{ stakeholder_id: string; role: string }> };
    const po = stakeholders.find((s) => s.role === "Product Owner")!;

    const startRes = await app.request(`/api/projects/${projectId}/interviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stakeholder_id: po.stakeholder_id, channel_mode: "live_chat" }),
    });
    expect(startRes.status).toBe(201);
    const { session } = (await startRes.json()) as { session: { session_id: string; transcript: unknown[] } };
    expect(session.transcript.length).toBe(1);

    // 3. Submit vague reply -> triggers precision_probe
    const vagueRes = await app.request(`/api/interviews/${session.session_id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "It should just be really fast and scalable." }),
    });
    const vagueData = (await vagueRes.json()) as {
      session: { active_strategy: string; last_classification: { primary_outcome: string } };
    };
    expect(vagueData.session.last_classification.primary_outcome).toBe("ambiguous_or_partial");
    expect(vagueData.session.active_strategy).toBe("precision_probe");

    // 4. Submit concrete quantified reply -> resolves gap
    const concreteRes = await app.request(`/api/interviews/${session.session_id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "Order Submission API must return confirmation within 350 ms at p95 under 500 concurrent users.",
      }),
    });
    const concreteData = (await concreteRes.json()) as {
      session: { last_classification: { primary_outcome: string } };
    };
    expect(["resolved", "contradiction_detected"]).toContain(
      concreteData.session.last_classification.primary_outcome
    );

    // 5. Adjudicate seeded blocking conflict with CREATE_COMPROMISE
    const confRes = await app.request(`/api/projects/${projectId}/conflicts`);
    const { conflicts, briefs } = (await confRes.json()) as {
      conflicts: Array<{ conflict_id: string; revision: number }>;
      briefs: Array<{ conflict_id: string; brief: { brief_id: string; assigned_adjudicator_id: string } }>;
    };
    expect(conflicts.length).toBeGreaterThanOrEqual(1);
    const conf = conflicts[0]!;
    const brief = briefs.find((b) => b.conflict_id === conf.conflict_id)!.brief;

    const adjRes = await app.request(`/api/projects/${projectId}/conflicts/${conf.conflict_id}/adjudicate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        brief_id: brief.brief_id,
        conflict_id: conf.conflict_id,
        expected_revision: conf.revision,
        adjudicator_stakeholder_id: brief.assigned_adjudicator_id,
        action: "create_compromise",
        rationale: "Decoupling initial acknowledgement from async KYC settlement satisfies both Product and Security.",
        compromise_proposition:
          "Order Submission API shall return an async acceptance response within 300 ms at p95 and complete KYC verification within 5 seconds.",
        compromise_taxonomy: "NFR.PerformanceEfficiency",
      }),
    });
    expect(adjRes.status).toBe(200);
    const adjData = (await adjRes.json()) as { resolved: boolean; decision_id: string };
    expect(adjData.resolved).toBe(true);
    expect(adjData.decision_id).toMatch(/^DEC-/);

    // 6. Export Markdown & ReqIF XML RTM
    const mdRes = await app.request(`/api/projects/${projectId}/rtm?format=markdown`);
    expect(mdRes.status).toBe(200);
    const mdText = await mdRes.text();
    expect(mdText).toContain("Bidirectional Traceability Matrix");

    const xmlRes = await app.request(`/api/projects/${projectId}/rtm?format=reqif`);
    expect(xmlRes.status).toBe(200);
    const xmlText = await xmlRes.text();
    expect(xmlText).toContain("<REQ-IF");

    db.close();
  });
});

describe("Simulated SME Evaluation Harness", () => {
  test("Runs Archetype A (Legacy Modernization) and Archetype B (High-Conflict) end-to-end", async () => {
    const scoreA = await runBenchmarkScenario(BENCHMARK_SCENARIOS[0]!);
    expect(scoreA.total_sme_turns).toBeGreaterThan(0);
    expect(scoreA.negative_control_specificity).toBe(1.0);
    expect(scoreA.provenance_grounding_rate).toBe(1.0);

    const scoreB = await runBenchmarkScenario(BENCHMARK_SCENARIOS[1]!);
    expect(scoreB.total_sme_turns).toBeGreaterThan(0);
    expect(scoreB.budget_compliance_rate).toBe(1.0);
  });
});
