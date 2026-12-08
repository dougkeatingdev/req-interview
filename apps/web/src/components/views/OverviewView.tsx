import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  GitBranch,
  MessageSquare,
  ShieldAlert,
  Sparkles,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { ProjectSummary } from "@/lib/api";

interface Props {
  summary: ProjectSummary;
  onNavigate: (tab: string) => void;
  onRefresh: () => void;
}

const DECISION_BADGE: Record<
  string,
  { label: string; variant: "success" | "danger" | "warning" | "info" }
> = {
  ready_for_signoff: { label: "Ready for PM Sign-Off", variant: "success" },
  hitl_adjudication_required: { label: "HITL Adjudication Required", variant: "danger" },
  continue_elicitation: { label: "Continue Elicitation", variant: "info" },
  diminishing_returns_review: { label: "Diminishing Returns Review", variant: "warning" },
};

export function OverviewView({ summary, onNavigate }: Props) {
  const { project, charter, convergence, counts } = summary;
  const decBadge = DECISION_BADGE[convergence.decision] ?? {
    label: convergence.decision,
    variant: "info" as const,
  };
  const passedCount = convergence.gates.filter((g) => g.passed).length;

  return (
    <div className="space-y-6">
      {/* Header banner */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight">{project.name}</h1>
            <Badge variant={decBadge.variant}>{decBadge.label}</Badge>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{project.product_brief}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => onNavigate("interviews")}>
            <MessageSquare className="h-4 w-4" />
            Run Adaptive Interview
          </Button>
          <Button size="sm" onClick={() => onNavigate("conflicts")}>
            <ShieldAlert className="h-4 w-4" />
            Adjudicate Conflicts ({counts.conflicts_open})
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="cursor-pointer hover:border-primary/40" onClick={() => onNavigate("gaps")}>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              Open Knowledge Gaps <Sparkles className="h-4 w-4 text-primary" />
            </CardDescription>
            <CardTitle className="text-3xl">
              {counts.gaps_open}
              <span className="ml-1.5 text-sm font-normal text-muted-foreground">
                / {counts.gaps_total} total
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            VOI-prioritized DAG ledger
          </CardContent>
        </Card>

        <Card
          className="cursor-pointer hover:border-primary/40"
          onClick={() => onNavigate("conflicts")}
        >
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              Open Conflicts <AlertTriangle className="h-4 w-4 text-rose-500" />
            </CardDescription>
            <CardTitle className="text-3xl">{counts.conflicts_open}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            HITL Decision Briefs awaiting ruling
          </CardContent>
        </Card>

        <Card
          className="cursor-pointer hover:border-primary/40"
          onClick={() => onNavigate("requirements")}
        >
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              EARS Requirements <FileText className="h-4 w-4 text-emerald-600" />
            </CardDescription>
            <CardTitle className="text-3xl">{counts.requirements}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {counts.claims} active claims • {counts.parking_lot} parked items
          </CardContent>
        </Card>

        <Card className="cursor-pointer hover:border-primary/40" onClick={() => onNavigate("graph")}>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center justify-between">
              Knowledge Graph <GitBranch className="h-4 w-4 text-sky-600" />
            </CardDescription>
            <CardTitle className="text-3xl">{counts.entities}</CardTitle>
          </CardHeader>
          <CardContent className="flex items-center gap-2 text-xs text-muted-foreground">
            <Users className="h-3.5 w-3.5" /> {counts.stakeholders} SMEs • {counts.documents} docs
          </CardContent>
        </Card>
      </div>

      {/* 6-Gate Convergence Scorecard */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>6-Gate Convergence Scorecard</CardTitle>
              <CardDescription>
                Quantitative stopping criteria evaluated against the live Knowledge Graph (
                {passedCount}/{convergence.gates.length} gates passing)
              </CardDescription>
            </div>
            <Badge variant={passedCount === convergence.gates.length ? "success" : "secondary"}>
              {Math.round((passedCount / Math.max(1, convergence.gates.length)) * 100)}% Converged
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            {convergence.gates.map((gate) => {
              const isCountGate =
                gate.gate_id.includes("CONFLICT") || gate.gate_id.includes("VOI_GAPS");
              const pct = isCountGate
                ? gate.passed
                  ? 100
                  : 0
                : Math.min(100, Math.round((gate.observed / Math.max(0.01, gate.threshold)) * 100));

              return (
                <div key={gate.gate_id} className="rounded-lg border p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold tracking-wide text-foreground">
                      {gate.gate_id.replace(/_/g, " ")}
                    </span>
                    {gate.passed ? (
                      <Badge variant="success" className="gap-1">
                        <CheckCircle2 className="h-3 w-3" /> PASS
                      </Badge>
                    ) : (
                      <Badge variant="danger">FAIL</Badge>
                    )}
                  </div>
                  <p className="mt-1.5 text-xs text-muted-foreground">{gate.detail}</p>
                  <div className="mt-2.5 flex items-center gap-2">
                    <Progress
                      value={pct}
                      className="h-1.5"
                      indicatorClassName={gate.passed ? "bg-emerald-500" : "bg-rose-500"}
                    />
                    <span className="w-16 text-right font-mono text-[11px] text-muted-foreground">
                      {isCountGate
                        ? `${gate.observed} / ≤${gate.threshold}`
                        : `${Math.round(gate.observed * 100)}% / ${Math.round(gate.threshold * 100)}%`}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {convergence.recommended_actions.length > 0 && (
            <div className="rounded-lg border bg-muted/40 p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Orchestrator Recommended Actions
              </div>
              <ul className="mt-2 space-y-1.5 text-sm">
                {convergence.recommended_actions.map((action, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                    <span>{action}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Active Charter Snapshot */}
      {charter && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Scope Charter ({charter.charter_id} v{charter.version})</CardTitle>
                <CardDescription>Canonical epistemic firewall preventing scope creep</CardDescription>
              </div>
              <Badge variant={charter.approved_by_pm ? "success" : "warning"}>
                {charter.approved_by_pm ? "PM Approved" : "Awaiting PM Sign-Off"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-3">
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Chartered Capabilities
              </h4>
              <ul className="mt-2 space-y-1.5 text-sm">
                {charter.target_capabilities.map((c) => (
                  <li key={c.temp_id} className="flex items-center gap-2">
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {c.temp_id}
                    </Badge>
                    <span className="font-medium">{c.canonical_name}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                ISO 25010:2023 Triggers
              </h4>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {charter.domain_triggers.map((t) => (
                  <Badge key={t} variant="info">
                    {t.replace(/_/g, " ")}
                  </Badge>
                ))}
              </div>
            </div>
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Explicit Non-Goals
              </h4>
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {charter.explicit_non_goals.map((ng, i) => (
                  <li key={i}>• {ng}</li>
                ))}
              </ul>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
