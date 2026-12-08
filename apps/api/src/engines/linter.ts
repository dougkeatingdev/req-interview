import {
  type AmbiguityLintResult,
  type EARSRequirement,
  type RequirementTaxonomy,
  renderEarsStatement,
} from "@req-elicit/shared";

export type ViolationRemediation = "repairable_by_rewrite" | "requires_sme_input";

export interface LintViolation {
  rule_id: string;
  severity: "error" | "warning";
  remediation: ViolationRemediation;
  matched_text: string;
  message: string;
}

export interface DetailedLintReport {
  result: AmbiguityLintResult;
  violations: LintViolation[];
  needs_sme_input: boolean;
  repairable_errors: LintViolation[];
}

// 1. Subjective / untestable buzzwords
const VAGUE_TERMS_PATTERN =
  /\b(fast|quick(?:ly)?|rapid(?:ly)?|scalable|user[- ]friendly|intuitive|seamless(?:ly)?|robust|flexible|efficient(?:ly)?|appropriate(?:ly)?|adequate(?:ly)?|reasonable|timely|minimal|optimal|sufficient(?:ly)?|easy to use|high performance|modern|state[- ]of[- ]the[- ]art|near[- ]real[- ]time|secure(?:ly)? enough)\b/gi;

// 2. Escape clauses, weak modals, and non-binding hedges
const ESCAPE_CLAUSES_PATTERN =
  /\b(should|may|might|could|try to|attempt to|if possible|where applicable|as needed|as appropriate|etc\.?|and\/or|tbd|tba|to be determined|usually|generally)\b/gi;

// 3. Unbounded absolutes
const UNBOUNDED_ABSOLUTE_PATTERN =
  /\b(100%|never fail|zero downtime|all possible|always available|any user)\b/gi;

// 4. Passive voice right after 'shall'
const PASSIVE_VOICE_PATTERN =
  /\bshall\s+be\s+(?:[a-z]+ed|done|made|kept|sent|stored|encrypted|logged|validated|processed)\b/i;

// 5. Concrete numeric bound + recognizable unit/metric pattern for quantitative NFRs
const QUANTITATIVE_BOUND_PATTERN =
  /\b\d+(?:\.\d+)?\s*(?:%|percent|ms|milliseconds?|s|sec|seconds?|min|minutes?|h|hrs?|hours?|days?|months?|years?|kb|mb|gb|tb|rps|tps|qps|users?|sessions?|concurrent|retries|attempts|bits?|aes-\d+|tls\s*1\.\d|rto|rpo)\b/i;

const QUANTITATIVE_NFR_TAXONOMIES = new Set<RequirementTaxonomy>([
  "NFR.PerformanceEfficiency",
  "NFR.Reliability",
  "NFR.Observability",
]);

/**
 * Deterministic ISO/IEC/IEEE 29148 & INCOSE ambiguity/testability linter.
 */
export function lintRequirement(
  req: Pick<
    EARSRequirement,
    | "req_type"
    | "taxonomy"
    | "ears_statement"
    | "system_name"
    | "system_response"
    | "feature_condition"
    | "state_condition"
    | "trigger_condition"
    | "unwanted_condition"
    | "acceptance_criteria"
  >,
  clusterHasMetrics = false
): DetailedLintReport {
  const violations: LintViolation[] = [];
  const statement = req.ears_statement || renderEarsStatement(req);
  const responseBody = req.system_response;

  // Rule L01: Vague / subjective modifiers
  for (const match of statement.matchAll(VAGUE_TERMS_PATTERN)) {
    const term = match[0];
    violations.push({
      rule_id: "L01_VAGUE_MODIFIER",
      severity: "error",
      remediation: clusterHasMetrics ? "repairable_by_rewrite" : "requires_sme_input",
      matched_text: term,
      message: `Subjective modifier '${term}' is not objectively testable.`,
    });
  }

  // Rule L02: Weak modals & escape clauses
  for (const match of statement.matchAll(ESCAPE_CLAUSES_PATTERN)) {
    const term = match[0];
    violations.push({
      rule_id: "L02_ESCAPE_CLAUSE",
      severity: "error",
      remediation: "repairable_by_rewrite",
      matched_text: term,
      message: `Non-binding or ambiguous construct '${term}' breaks testability.`,
    });
  }

  // Rule L03: Passive voice obscuring system responsibility
  const passiveMatch = statement.match(PASSIVE_VOICE_PATTERN);
  if (passiveMatch) {
    violations.push({
      rule_id: "L03_PASSIVE_VOICE",
      severity: "error",
      remediation: "repairable_by_rewrite",
      matched_text: passiveMatch[0],
      message: "Use active voice specifying what the named system shall perform.",
    });
  }

  // Rule L04: Compound / non-atomic requirement detection
  const shallCount = (statement.toLowerCase().match(/\bshall\s+/g) ?? []).length;
  if (shallCount > 1 || responseBody.includes(";")) {
    violations.push({
      rule_id: "L04_NON_ATOMIC",
      severity: "error",
      remediation: "repairable_by_rewrite",
      matched_text: responseBody.slice(0, 80),
      message: "Split compound requirements into separate atomic EARS statements.",
    });
  }

  // Rule L05: Quantitative NFR must include a measurable threshold
  if (
    req.req_type === "non_functional" &&
    QUANTITATIVE_NFR_TAXONOMIES.has(req.taxonomy) &&
    !QUANTITATIVE_BOUND_PATTERN.test(statement)
  ) {
    violations.push({
      rule_id: "L05_UNQUANTIFIED_NFR",
      severity: "error",
      remediation: clusterHasMetrics ? "repairable_by_rewrite" : "requires_sme_input",
      matched_text: req.taxonomy,
      message: `${req.taxonomy} requirement lacks a measurable numeric bound and unit.`,
    });
  }

  // Rule L06: Unbounded absolutes
  for (const match of statement.matchAll(UNBOUNDED_ABSOLUTE_PATTERN)) {
    violations.push({
      rule_id: "L06_UNBOUNDED_ABSOLUTE",
      severity: "error",
      remediation: "requires_sme_input",
      matched_text: match[0],
      message: `Absolute '${match[0]}' cannot be verified; define realistic SLA or role scope.`,
    });
  }

  // Rule L07: Verification method alignment
  if (req.taxonomy === "NFR.PerformanceEfficiency" && req.acceptance_criteria.length > 0) {
    const methods = new Set(req.acceptance_criteria.map((ac) => ac.verification_method));
    if (methods.size === 1 && methods.has("inspection_audit")) {
      violations.push({
        rule_id: "L07_VERIFICATION_MISMATCH",
        severity: "error",
        remediation: "repairable_by_rewrite",
        matched_text: "inspection_audit",
        message: "Performance NFR requires automated_load_test, not inspection_audit alone.",
      });
    }
  }

  const errors = violations.filter((v) => v.severity === "error");
  const flagged = [...new Set(errors.map((v) => v.matched_text))].sort();
  const result: AmbiguityLintResult = {
    passed: errors.length === 0,
    flagged_terms: flagged,
    is_testable: errors.length === 0 && req.acceptance_criteria.length > 0,
    notes: errors.length > 0 ? errors.map((v) => `[${v.rule_id}] ${v.message}`).join("; ") : null,
  };

  const needs_sme_input = errors.some((v) => v.remediation === "requires_sme_input");
  const repairable_errors = errors.filter((v) => v.remediation === "repairable_by_rewrite");

  return {
    result,
    violations,
    needs_sme_input,
    repairable_errors,
  };
}

/**
 * Lightweight inline lint preview for arbitrary compromise proposition text in the UI.
 */
export function lintRawProposition(
  proposition: string,
  taxonomy: RequirementTaxonomy
): DetailedLintReport {
  return lintRequirement(
    {
      req_type: taxonomy.startsWith("NFR.") ? "non_functional" : "functional",
      taxonomy,
      ears_statement: proposition,
      system_name: "System",
      system_response: proposition,
      feature_condition: null,
      state_condition: null,
      trigger_condition: null,
      unwanted_condition: null,
      acceptance_criteria: [],
    },
    false
  );
}
