import type { QuantifiedMetric } from "@req-elicit/shared";

export type NumericRelation =
  | "incomparable_units"
  | "condition_check_required"
  | "equivalent"
  | "disjoint_conflict"
  | "new_tightens_existing"
  | "existing_tightens_new"
  | "partial_overlap";

// Base unit normalization table: unit -> [dimension, multiplier_to_base]
export const UNIT_REGISTRY: Record<string, [string, number]> = {
  ms: ["time", 1.0],
  milliseconds: ["time", 1.0],
  millisecond: ["time", 1.0],
  s: ["time", 1_000.0],
  sec: ["time", 1_000.0],
  second: ["time", 1_000.0],
  seconds: ["time", 1_000.0],
  min: ["time", 60_000.0],
  minute: ["time", 60_000.0],
  minutes: ["time", 60_000.0],
  h: ["time", 3_600_000.0],
  hr: ["time", 3_600_000.0],
  hrs: ["time", 3_600_000.0],
  hour: ["time", 3_600_000.0],
  hours: ["time", 3_600_000.0],
  day: ["time", 86_400_000.0],
  days: ["time", 86_400_000.0],
  year: ["time", 31_536_000_000.0],
  years: ["time", 31_536_000_000.0],
  kb: ["bytes", 1_024.0],
  mb: ["bytes", 1_048_576.0],
  gb: ["bytes", 1_073_741_824.0],
  tb: ["bytes", 1_099_511_627_776.0],
  percent: ["ratio", 1.0],
  "%": ["ratio", 1.0],
  rps: ["rate", 1.0],
  tps: ["rate", 1.0],
  qps: ["rate", 1.0],
  users: ["count", 1.0],
  concurrent_users: ["count", 1.0],
  sessions: ["count", 1.0],
};

interface Interval {
  low: number;
  high: number;
  lowInc: boolean;
  highInc: boolean;
}

function isClose(a: number, b: number, relTol = 1e-4): boolean {
  if (a === b) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= relTol * Math.max(Math.abs(a), Math.abs(b));
}

function toInterval(m: QuantifiedMetric, scale: number): Interval {
  const v = m.value * scale;
  const u = m.upper_value !== null && m.upper_value !== undefined ? m.upper_value * scale : v;
  switch (m.operator) {
    case "lt":
      return { low: -Infinity, high: v, lowInc: false, highInc: false };
    case "lte":
      return { low: -Infinity, high: v, lowInc: false, highInc: true };
    case "gt":
      return { low: v, high: Infinity, lowInc: false, highInc: false };
    case "gte":
      return { low: v, high: Infinity, lowInc: true, highInc: false };
    case "eq":
      return { low: v, high: v, lowInc: true, highInc: true };
    case "between":
      return { low: v, high: u, lowInc: true, highInc: true };
  }
}

function isSubset(inner: Interval, outer: Interval): boolean {
  const lowOk =
    inner.low > outer.low ||
    (isClose(inner.low, outer.low) && (outer.lowInc || !inner.lowInc));
  const highOk =
    inner.high < outer.high ||
    (isClose(inner.high, outer.high) && (outer.highInc || !inner.highInc));
  return lowOk && highOk;
}

function intervalsDisjoint(a: Interval, b: Interval): boolean {
  if (a.high < b.low || b.high < a.low) return true;
  if (isClose(a.high, b.low) && !(a.highInc && b.lowInc)) return true;
  if (isClose(b.high, a.low) && !(b.highInc && a.lowInc)) return true;
  return false;
}

/**
 * Stage 2.2: Evaluates mathematical compatibility between two quantified constraints.
 */
export function compareMetrics(
  newM: QuantifiedMetric,
  existingM: QuantifiedMetric
): NumericRelation {
  const u1 = UNIT_REGISTRY[newM.unit.toLowerCase().trim()];
  const u2 = UNIT_REGISTRY[existingM.unit.toLowerCase().trim()];
  if (!u1 || !u2 || u1[0] !== u2[0]) {
    return "incomparable_units";
  }

  const c1 = (newM.conditions ?? "").trim().toLowerCase();
  const c2 = (existingM.conditions ?? "").trim().toLowerCase();
  const conditionsDiffer = Boolean(c1 || c2) && c1 !== c2;

  const ivNew = toInterval(newM, u1[1]);
  const ivExt = toInterval(existingM, u2[1]);

  if (intervalsDisjoint(ivNew, ivExt)) {
    return conditionsDiffer ? "condition_check_required" : "disjoint_conflict";
  }

  const newInExt = isSubset(ivNew, ivExt);
  const extInNew = isSubset(ivExt, ivNew);

  if (newInExt && extInNew) {
    return conditionsDiffer ? "condition_check_required" : "equivalent";
  }
  if (newInExt) return "new_tightens_existing";
  if (extInNew) return "existing_tightens_new";
  return "partial_overlap";
}
