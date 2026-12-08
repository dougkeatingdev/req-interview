import type { EvaluationScorecard } from "@req-elicit/shared";
import { FlaskConical, Play } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";

interface ScenarioMeta {
  scenario_id: string;
  name: string;
  description: string;
  persona_count: number;
  doc_count: number;
  injected_conflict_count: number;
  gold_req_count: number;
}

export function EvalView() {
  const [scenarios, setScenarios] = useState<ScenarioMeta[]>([]);
  const [runs, setRuns] = useState<Array<{ run_id: string; scorecard: EvaluationScorecard }>>([]);
  const [runningId, setRunningId] = useState<string | null>(null);

  const load = async () => {
    const [sRes, rRes] = await Promise.all([api.listEvalScenarios(), api.listEvalRuns()]);
    setScenarios(sRes.scenarios);
    setRuns(rRes.runs);
  };

  useEffect(() => {
    load();
  }, []);

  const handleRun = async (scenarioId: string) => {
    setRunningId(scenarioId);
    try {
      await api.runEval(scenarioId);
      await load();
    } finally {
      setRunningId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold">Simulated SME Evaluation Harness</h2>
        <p className="text-sm text-muted-foreground">
          Closed-world synthetic benchmarks with leakage-proof REQUIRES_PROBE locks, Hungarian bipartite matching, and 4-dimension scorecards.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {scenarios.map((s) => (
          <Card key={s.scenario_id} className="flex flex-col justify-between">
            <CardHeader>
              <Badge variant="outline" className="w-fit font-mono">
                {s.scenario_id}
              </Badge>
              <CardTitle className="mt-1 text-base">{s.name}</CardTitle>
              <CardDescription className="text-xs">{s.description}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                <span>{s.persona_count} SMEs</span>
                <span>• {s.doc_count} Docs</span>
                <span>• {s.injected_conflict_count} Conflicts</span>
                <span>• {s.gold_req_count} Gold Reqs</span>
              </div>
              <Button
                className="w-full"
                size="sm"
                disabled={runningId !== null}
                onClick={() => handleRun(s.scenario_id)}
              >
                <Play className="h-3.5 w-3.5" />
                {runningId === s.scenario_id ? "Running Closed-World Sim..." : "Run Benchmark"}
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FlaskConical className="h-4 w-4" /> Benchmark Scorecards ({runs.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {runs.map(({ run_id, scorecard: sc }) => (
            <div key={run_id} className="rounded-lg border p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono text-xs text-muted-foreground mr-2">{run_id}</span>
                  <span className="font-semibold text-sm">{sc.scenario_name || sc.scenario_id}</span>
                </div>
                <div className="flex gap-2 text-xs">
                  <Badge variant="secondary">{sc.total_sme_turns} SME turns</Badge>
                  <Badge variant="secondary">{sc.predicted_req_count} EARS reqs</Badge>
                  <Badge variant="secondary">{sc.detected_conflict_count} conflicts</Badge>
                </div>
              </div>
              <div className="grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded border p-2.5">
                  <div className="text-muted-foreground">FR / NFR Recall</div>
                  <div className="mt-1 font-mono text-sm font-semibold">
                    {Math.round(sc.functional_recall * 100)}% / {Math.round(sc.nfr_recall * 100)}%
                  </div>
                </div>
                <div className="rounded border p-2.5">
                  <div className="text-muted-foreground">Probe Unlock / Scope Containment</div>
                  <div className="mt-1 font-mono text-sm font-semibold">
                    {Math.round(sc.probe_unlock_rate * 100)}% / {Math.round(sc.scope_containment_rate * 100)}%
                  </div>
                </div>
                <div className="rounded border p-2.5">
                  <div className="text-muted-foreground">Conflict F1 / Neg-Control Spec</div>
                  <div className="mt-1 font-mono text-sm font-semibold">
                    {sc.conflict_f1.toFixed(2)} / {Math.round(sc.negative_control_specificity * 100)}%
                  </div>
                </div>
                <div className="rounded border p-2.5">
                  <div className="text-muted-foreground">Linter Pass / Grounding</div>
                  <div className="mt-1 font-mono text-sm font-semibold">
                    {Math.round(sc.linter_pass_rate * 100)}% / {Math.round(sc.provenance_grounding_rate * 100)}%
                  </div>
                </div>
              </div>
            </div>
          ))}
          {runs.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Click <strong>Run Benchmark</strong> on any archetype above to execute an end-to-end closed-world evaluation.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
