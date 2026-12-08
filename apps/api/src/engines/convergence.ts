import type { ConvergenceReport, GateCheck, RequirementTaxonomy } from "@req-elicit/shared";
import type { ConvergenceGraphStats } from "../db/repository.ts";

export interface ConvergencePolicy {
  min_happy_path_coverage: number;
  min_error_path_coverage: number;
  min_nfr_taxonomy_coverage: number;
  max_open_blocking_conflicts: number;
  max_open_high_conflicts: number;
  min_must_corroboration_ratio: number;
  min_testability_ratio: number;
  max_open_high_voi_gaps: number;
  min_marginal_claims_per_turn: number;
}

export const DEFAULT_CONVERGENCE_POLICY: ConvergencePolicy = {
  min_happy_path_coverage: 1.0,
  min_error_path_coverage: 0.85,
  min_nfr_taxonomy_coverage: 1.0,
  max_open_blocking_conflicts: 0,
  max_open_high_conflicts: 0,
  min_must_corroboration_ratio: 0.7,
  min_testability_ratio: 0.92,
  max_open_high_voi_gaps: 0,
  min_marginal_claims_per_turn: 0.15,
};

function safeRatio(num: number, den: number): number {
  return den === 0 ? 1.0 : Number((num / den).toFixed(4));
}

/**
 * Evaluates all 6 orthogonal stopping gates and returns an actionable orchestration decision.
 */
export function evaluateConvergence(params: {
  graphStats: ConvergenceGraphStats;
  applicableNfrs: Set<RequirementTaxonomy>;
  policy?: ConvergencePolicy;
}): ConvergenceReport {
  const { graphStats, applicableNfrs, policy = DEFAULT_CONVERGENCE_POLICY } = params;

  const happyCov = safeRatio(graphStats.covered_happy_caps, graphStats.total_core_caps);
  const errorCov = safeRatio(graphStats.covered_error_caps, graphStats.total_core_caps);
  const missingNfrs = [...applicableNfrs]
    .filter((t) => !graphStats.covered_or_waived_nfrs.has(t))
    .sort();
  const nfrCov = safeRatio(applicableNfrs.size - missingNfrs.length, applicableNfrs.size);
  const testability = safeRatio(graphStats.testable_reqs, graphStats.total_reqs);
  const mustCorrob = safeRatio(graphStats.corroborated_must_reqs, graphStats.total_must_reqs);

  const gates: GateCheck[] = [
    {
      gate_id: "G1a_FUNCTIONAL_HAPPY_PATH",
      passed: happyCov >= policy.min_happy_path_coverage && graphStats.total_core_caps > 0,
      observed: happyCov,
      threshold: policy.min_happy_path_coverage,
      detail: `${graphStats.covered_happy_caps}/${graphStats.total_core_caps} core capabilities covered with actor workflows.`,
    },
    {
      gate_id: "G1b_FUNCTIONAL_ERROR_STATES",
      passed: errorCov >= policy.min_error_path_coverage && graphStats.total_core_caps > 0,
      observed: errorCov,
      threshold: policy.min_error_path_coverage,
      detail: `${graphStats.covered_error_caps}/${graphStats.total_core_caps} core capabilities define unwanted behavior (error states).`,
    },
    {
      gate_id: "G2_NFR_TAXONOMY_COVERAGE",
      passed: nfrCov >= policy.min_nfr_taxonomy_coverage,
      observed: nfrCov,
      threshold: policy.min_nfr_taxonomy_coverage,
      detail: `Missing NFR categories: ${missingNfrs.length > 0 ? missingNfrs.join(", ") : "none"}.`,
    },
    {
      gate_id: "G3_CONFLICT_CLEARANCE",
      passed:
        graphStats.open_blocking_conflicts <= policy.max_open_blocking_conflicts &&
        graphStats.open_high_conflicts <= policy.max_open_high_conflicts,
      observed: graphStats.open_blocking_conflicts + graphStats.open_high_conflicts,
      threshold: policy.max_open_blocking_conflicts + policy.max_open_high_conflicts,
      detail: `${graphStats.open_blocking_conflicts} blocking, ${graphStats.open_high_conflicts} high conflicts remain open.`,
    },
    {
      gate_id: "G4_PROVENANCE_CORROBORATION",
      passed:
        graphStats.unverified_only_reqs === 0 &&
        mustCorrob >= policy.min_must_corroboration_ratio,
      observed: mustCorrob,
      threshold: policy.min_must_corroboration_ratio,
      detail: `${graphStats.unverified_only_reqs} unverified-only reqs; ${Math.round(mustCorrob * 100)}% of MUST reqs corroborated.`,
    },
    {
      gate_id: "G5_SPEC_TESTABILITY",
      passed: testability >= policy.min_testability_ratio && graphStats.total_reqs > 0,
      observed: testability,
      threshold: policy.min_testability_ratio,
      detail: `${graphStats.testable_reqs}/${graphStats.total_reqs} requirements pass ISO 29148 lint with Gherkin ACs.`,
    },
    {
      gate_id: "G6_HIGH_VOI_GAPS_CLOSED",
      passed: graphStats.open_high_voi_gaps <= policy.max_open_high_voi_gaps,
      observed: graphStats.open_high_voi_gaps,
      threshold: policy.max_open_high_voi_gaps,
      detail: `${graphStats.open_high_voi_gaps} open gaps with VOI >= 0.70.`,
    },
  ];

  const failedIds = new Set(gates.filter((g) => !g.passed).map((g) => g.gate_id));

  if (failedIds.size === 0) {
    return {
      decision: "ready_for_signoff",
      gates,
      missing_nfr_taxonomies: [],
      recommended_actions: ["Compile final RTM & export baseline specification for PM sign-off."],
    };
  }

  // If ONLY conflicts block convergence, route straight to HITL adjudication
  if (failedIds.size === 1 && failedIds.has("G3_CONFLICT_CLEARANCE")) {
    return {
      decision: "hitl_adjudication_required",
      gates,
      missing_nfr_taxonomies: [],
      recommended_actions: ["Present open Decision Briefs to Project Lead for conflict adjudication."],
    };
  }

  // Diminishing-returns circuit breaker
  if (
    graphStats.recent_claims_per_turn !== null &&
    graphStats.recent_claims_per_turn < policy.min_marginal_claims_per_turn &&
    !failedIds.has("G3_CONFLICT_CLEARANCE") &&
    !failedIds.has("G1a_FUNCTIONAL_HAPPY_PATH")
  ) {
    return {
      decision: "diminishing_returns_review",
      gates,
      missing_nfr_taxonomies: missingNfrs,
      recommended_actions: [
        `Marginal gain dropped to ${graphStats.recent_claims_per_turn.toFixed(2)} claims/turn; review remaining gates (${[...failedIds].join(", ")}) for manual waiver or targeted workshop.`,
      ],
    };
  }

  const actions: string[] = [];
  if (failedIds.has("G3_CONFLICT_CLEARANCE")) {
    actions.push("Escalate open blocking/high conflicts via HITL Decision Briefs.");
  }
  if (failedIds.has("G2_NFR_TAXONOMY_COVERAGE")) {
    actions.push(`Schedule NFR coverage prompts for: ${missingNfrs.join(", ")}.`);
  }
  if (failedIds.has("G1a_FUNCTIONAL_HAPPY_PATH") || failedIds.has("G1b_FUNCTIONAL_ERROR_STATES")) {
    actions.push("Inject error-state and workflow gap questions for uncovered core capabilities.");
  }
  if (failedIds.has("G5_SPEC_TESTABILITY") || failedIds.has("G6_HIGH_VOI_GAPS_CLOSED")) {
    actions.push("Schedule follow-up wave to close lint-spawned quantification and high-VOI gaps.");
  }
  if (failedIds.has("G4_PROVENANCE_CORROBORATION")) {
    actions.push("Add confirmation prompts for uncorroborated MUST requirements to secondary SMEs.");
  }

  return {
    decision: "continue_elicitation",
    gates,
    missing_nfr_taxonomies: missingNfrs,
    recommended_actions: actions,
  };
}
