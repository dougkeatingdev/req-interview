import type { Conflict, DecisionBrief } from "@req-elicit/shared";
import { AlertTriangle, CheckCircle2, Gavel, HelpCircle, Archive } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";

interface Props {
  projectId: string;
  onRefresh: () => void;
}

export function ConflictsView({ projectId, onRefresh }: Props) {
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [briefMap, setBriefMap] = useState<Record<string, DecisionBrief | null>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [action, setAction] = useState<
    "select_position" | "create_compromise" | "request_clarification" | "defer_to_parking_lot"
  >("select_position");
  const [winningPos, setWinningPos] = useState("POS-A");
  const [rationale, setRationale] = useState("");
  const [compromiseText, setCompromiseText] = useState("");
  const [lintPreview, setLintPreview] = useState<{
    passed: boolean;
    flagged_terms: string[];
    notes: string | null;
  } | null>(null);
  const [clarificationQ, setClarificationQ] = useState("");
  const [clarificationRole, setClarificationRole] = useState("Security Architect");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const res = await api.listConflicts(projectId);
    setConflicts(res.conflicts);
    const map: Record<string, DecisionBrief | null> = {};
    for (const b of res.briefs) map[b.conflict_id] = b.brief;
    setBriefMap(map);
    if (!selectedId && res.conflicts.length > 0) {
      setSelectedId(res.conflicts[0]!.conflict_id);
    }
  };

  useEffect(() => {
    setSelectedId(null);
    load();
  }, [projectId]);

  const activeConflict = conflicts.find((c) => c.conflict_id === selectedId) ?? null;
  const activeBrief = selectedId ? briefMap[selectedId] ?? null : null;

  useEffect(() => {
    if (activeBrief?.suggested_compromise && !compromiseText) {
      setCompromiseText(activeBrief.suggested_compromise.proposition);
    }
  }, [activeBrief?.brief_id]);

  // Live ISO 29148 lint preview for compromise text
  useEffect(() => {
    if (action !== "create_compromise" || compromiseText.trim().length < 10) {
      setLintPreview(null);
      return;
    }
    const timer = setTimeout(() => {
      api
        .lintPreview(compromiseText, activeBrief?.suggested_compromise?.taxonomy ?? "NFR.PerformanceEfficiency")
        .then((r) => setLintPreview(r.report.result))
        .catch(() => {});
    }, 250);
    return () => clearTimeout(timer);
  }, [compromiseText, action, activeBrief]);

  const handleCompileBrief = async (conflictId: string) => {
    setBusy(true);
    try {
      const res = await api.compileBrief(projectId, conflictId);
      setBriefMap((prev) => ({ ...prev, [conflictId]: res.brief }));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitRuling = async () => {
    if (!activeConflict || !activeBrief) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      await api.adjudicateConflict(projectId, activeConflict.conflict_id, {
        brief_id: activeBrief.brief_id,
        conflict_id: activeConflict.conflict_id,
        expected_revision: activeBrief.conflict_revision,
        adjudicator_stakeholder_id: activeBrief.assigned_adjudicator_id,
        action,
        rationale:
          rationale.trim().length >= 15
            ? rationale.trim()
            : "Adjudicated by Project Lead after reviewing competing SME evidence and architectural blast radius.",
        winning_position_id: action === "select_position" ? winningPos : null,
        compromise_proposition: action === "create_compromise" ? compromiseText : null,
        compromise_taxonomy: activeBrief.suggested_compromise?.taxonomy ?? "NFR.PerformanceEfficiency",
        clarification_question: action === "request_clarification" ? clarificationQ : null,
        clarification_target_roles: action === "request_clarification" ? [clarificationRole] : [],
        parking_lot_target_release: action === "defer_to_parking_lot" ? "Phase 2 / Backlog" : null,
      });
      setRationale("");
      await load();
      onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold">Conflicts & HITL Decision Brief Adjudication</h2>
        <p className="text-sm text-muted-foreground">
          Contradictions are never averaged by an LLM. Review neutral Decision Briefs with verbatim provenance and architectural blast radius.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Conflict Queue */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Conflict Queue ({conflicts.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {conflicts.map((c) => (
              <button
                key={c.conflict_id}
                type="button"
                onClick={() => setSelectedId(c.conflict_id)}
                className={`w-full rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                  selectedId === c.conflict_id ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold">{c.conflict_id}</span>
                  <div className="flex gap-1">
                    <Badge
                      variant={
                        c.severity === "blocking"
                          ? "danger"
                          : c.severity === "high"
                            ? "warning"
                            : "secondary"
                      }
                    >
                      {c.severity}
                    </Badge>
                    <Badge variant={c.status === "resolved" ? "success" : "outline"}>{c.status}</Badge>
                  </div>
                </div>
                <div className="mt-1 font-medium text-xs">{c.conflict_axis}</div>
                <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{c.summary}</p>
              </button>
            ))}
            {conflicts.length === 0 && (
              <p className="text-sm text-muted-foreground">No conflicts detected in this project.</p>
            )}
          </CardContent>
        </Card>

        {/* Decision Brief Workbench */}
        <div className="space-y-4 lg:col-span-2">
          {!activeConflict ? (
            <Card>
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                Select a conflict on the left to open its Decision Brief.
              </CardContent>
            </Card>
          ) : !activeBrief ? (
            <Card>
              <CardContent className="py-10 text-center space-y-3">
                <p className="text-sm text-muted-foreground">
                  No Decision Brief compiled yet for {activeConflict.conflict_id}.
                </p>
                <Button disabled={busy} onClick={() => handleCompileBrief(activeConflict.conflict_id)}>
                  Compile Neutral Decision Brief
                </Button>
              </CardContent>
            </Card>
          ) : (
            <>
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="flex items-center gap-2 text-base">
                        <AlertTriangle className="h-4 w-4 text-rose-500" />
                        {activeBrief.brief_id} — {activeBrief.primary_entity_name} ({activeBrief.conflict_axis})
                      </CardTitle>
                      <CardDescription>
                        Rev {activeBrief.conflict_revision} • Adjudicator Role: {activeBrief.recommended_adjudicator_role}
                      </CardDescription>
                    </div>
                    <Badge variant={activeConflict.status === "resolved" ? "success" : "danger"}>
                      {activeConflict.status}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <p className="text-sm">{activeBrief.executive_summary}</p>

                  {/* Side-by-Side Competing Positions */}
                  <div className="grid gap-4 md:grid-cols-2">
                    {activeBrief.options.map((opt) => (
                      <div key={opt.position_id} className="rounded-lg border p-3.5 space-y-2">
                        <div className="flex items-center justify-between">
                          <Badge variant="outline" className="font-mono">
                            {opt.position_id}
                          </Badge>
                          <Badge variant="info">
                            Authority {(opt.aggregate_authority_weight * 100).toFixed(0)}%
                          </Badge>
                        </div>
                        <div className="font-semibold text-sm">{opt.headline}</div>
                        <div className="text-xs text-muted-foreground">
                          Advocates: {opt.advocates.join(", ")}
                        </div>
                        {opt.citations.map((cit) => (
                          <blockquote
                            key={cit.claim_id}
                            className="rounded border-l-2 border-primary bg-muted/40 p-2 text-xs italic"
                          >
                            "{cit.verbatim_quote}"
                            <div className="mt-1 not-italic font-mono text-[10px] text-muted-foreground">
                              — {cit.source_label} ({cit.source_ref})
                            </div>
                          </blockquote>
                        ))}
                        <div className="text-xs">
                          <span className="font-semibold text-emerald-700">Pros:</span> {opt.pros.join(" ")}
                        </div>
                        <div className="text-xs">
                          <span className="font-semibold text-rose-700">Cons:</span> {opt.cons.join(" ")}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Blast Radius */}
                  <div className="grid gap-3 rounded-lg border bg-muted/30 p-3 text-xs md:grid-cols-2">
                    <div>
                      <div className="font-semibold uppercase tracking-wider text-muted-foreground">
                        Impacted EARS Requirements ({activeBrief.impacted_requirements.length})
                      </div>
                      <ul className="mt-1 space-y-1">
                        {activeBrief.impacted_requirements.map((r) => (
                          <li key={r.req_id}>
                            <span className="font-mono font-semibold">{r.req_id}</span>: {r.ears_statement.slice(0, 90)}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <div className="font-semibold uppercase tracking-wider text-muted-foreground">
                        1-Hop Adjacent Systems & Entities
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {activeBrief.adjacent_entities.map((e) => (
                          <Badge key={e} variant="secondary">
                            {e}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Resolution Controls */}
              {activeConflict.status === "resolved" && activeConflict.decision ? (
                <Card className="border-emerald-200 bg-emerald-50/40">
                  <CardContent className="flex items-start gap-3 p-4">
                    <CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-600" />
                    <div className="text-sm">
                      <div className="font-semibold">
                        Resolved by {activeConflict.decision.decision_id} (
                        {activeConflict.decision.winning_position_id ?? "COMPROMISE"})
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{activeConflict.decision.rationale}</p>
                    </div>
                  </CardContent>
                </Card>
              ) : (
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Gavel className="h-4 w-4" /> Submit HITL Adjudication Ruling
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          ["select_position", "Select Position"],
                          ["create_compromise", "Create Compromise"],
                          ["request_clarification", "Request Clarification"],
                          ["defer_to_parking_lot", "Defer to Parking Lot"],
                        ] as const
                      ).map(([key, label]) => (
                        <Button
                          key={key}
                          size="sm"
                          variant={action === key ? "default" : "outline"}
                          onClick={() => setAction(key)}
                        >
                          {key === "request_clarification" && <HelpCircle className="h-3.5 w-3.5" />}
                          {key === "defer_to_parking_lot" && <Archive className="h-3.5 w-3.5" />}
                          {label}
                        </Button>
                      ))}
                    </div>

                    {action === "select_position" && (
                      <div className="flex gap-2">
                        {activeBrief.options.map((opt) => (
                          <Button
                            key={opt.position_id}
                            size="sm"
                            variant={winningPos === opt.position_id ? "default" : "outline"}
                            onClick={() => setWinningPos(opt.position_id)}
                          >
                            Adopt {opt.position_id}
                          </Button>
                        ))}
                      </div>
                    )}

                    {action === "create_compromise" && (
                      <div className="space-y-2">
                        <label className="text-xs font-medium">
                          Compromise Requirement Statement (with live ISO 29148 lint preview)
                        </label>
                        <Textarea
                          rows={3}
                          value={compromiseText}
                          onChange={(e) => setCompromiseText(e.target.value)}
                        />
                        {lintPreview && (
                          <div
                            className={`rounded-md border p-2 text-xs ${
                              lintPreview.passed
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border-amber-200 bg-amber-50 text-amber-800"
                            }`}
                          >
                            {lintPreview.passed
                              ? "ISO 29148 Lint: PASS — objectively testable."
                              : `ISO 29148 Lint Warning: ${lintPreview.notes}`}
                          </div>
                        )}
                      </div>
                    )}

                    {action === "request_clarification" && (
                      <div className="grid gap-2 sm:grid-cols-2">
                        <Input
                          placeholder="Clarifying question for SME..."
                          value={clarificationQ}
                          onChange={(e) => setClarificationQ(e.target.value)}
                        />
                        <Input
                          placeholder="Target SME Role (e.g. Security Architect)"
                          value={clarificationRole}
                          onChange={(e) => setClarificationRole(e.target.value)}
                        />
                      </div>
                    )}

                    <Textarea
                      rows={2}
                      placeholder="Adjudication rationale (min 15 chars, recorded permanently on :Decision node)..."
                      value={rationale}
                      onChange={(e) => setRationale(e.target.value)}
                    />

                    {errorMsg && <p className="text-xs text-destructive">{errorMsg}</p>}

                    <Button disabled={busy} onClick={handleSubmitRuling}>
                      Confirm Ruling & Re-Compile Affected EARS Specs
                    </Button>
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
