import type { EARSRequirement, ParkingLotItem } from "@req-elicit/shared";
import { CheckCircle2, Download, RefreshCw, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";

interface Props {
  projectId: string;
  onRefresh: () => void;
}

export function RequirementsView({ projectId, onRefresh }: Props) {
  const [reqs, setReqs] = useState<EARSRequirement[]>([]);
  const [parkingLot, setParkingLot] = useState<ParkingLotItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const load = async () => {
    const [rRes, pRes] = await Promise.all([
      api.listRequirements(projectId),
      api.listParkingLot(projectId),
    ]);
    setReqs(rRes.requirements);
    setParkingLot(pRes.items);
  };

  useEffect(() => {
    load();
  }, [projectId]);

  const handleSynthesize = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await api.synthesizeRequirements(projectId);
      await load();
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async (reqId: string) => {
    setErrorMsg(null);
    try {
      await api.approveRequirement(projectId, reqId);
      await load();
      onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDownload = async (format: "markdown" | "reqif") => {
    const text = await api.exportRtmText(projectId, format);
    const blob = new Blob([text], {
      type: format === "markdown" ? "text/markdown" : "application/xml",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${projectId}-RTM.${format === "markdown" ? "md" : "reqif.xml"}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">EARS Requirements Registry & Bidirectional RTM</h2>
          <p className="text-sm text-muted-foreground">
            Compiled from verified claims with ISO/IEC/IEEE 29148 linting, Gherkin acceptance criteria, and full provenance.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => handleDownload("markdown")}>
            <Download className="h-4 w-4" /> Export Markdown RTM
          </Button>
          <Button variant="outline" size="sm" onClick={() => handleDownload("reqif")}>
            <Download className="h-4 w-4" /> Export ReqIF XML
          </Button>
          <Button size="sm" disabled={busy} onClick={handleSynthesize}>
            <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} /> Synthesize EARS Specs
          </Button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
          {errorMsg}
        </div>
      )}

      <Tabs defaultValue="requirements">
        <TabsList>
          <TabsTrigger value="requirements">EARS Requirements ({reqs.length})</TabsTrigger>
          <TabsTrigger value="parking">Parking Lot / Phase 2 ({parkingLot.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="requirements" className="space-y-3">
          {reqs.map((r) => (
            <Card key={r.req_id}>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="font-mono font-semibold">
                      {r.req_id}
                    </Badge>
                    <Badge
                      variant={
                        r.status === "approved"
                          ? "success"
                          : r.status === "contested"
                            ? "danger"
                            : r.status === "pending_review"
                              ? "info"
                              : "warning"
                      }
                    >
                      {r.status}
                    </Badge>
                    <Badge variant="secondary">{r.ears_pattern}</Badge>
                    <Badge variant="outline" className="uppercase">
                      {r.priority}
                    </Badge>
                    <span className="font-mono text-xs text-muted-foreground">{r.taxonomy}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {r.lint_result && (
                      <Badge variant={r.lint_result.passed ? "success" : "danger"}>
                        {r.lint_result.passed ? "ISO 29148 PASS" : "LINT FAIL"}
                      </Badge>
                    )}
                    {r.status === "pending_review" && (
                      <Button size="sm" variant="outline" onClick={() => handleApprove(r.req_id)}>
                        <ShieldCheck className="h-3.5 w-3.5" /> Approve
                      </Button>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="rounded-lg border bg-muted/30 p-3 text-sm font-medium">
                  {r.ears_statement}
                </div>

                {r.lint_result && !r.lint_result.passed && r.lint_result.notes && (
                  <div className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
                    {r.lint_result.notes}
                  </div>
                )}

                {r.acceptance_criteria.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Gherkin Acceptance Criteria
                    </div>
                    {r.acceptance_criteria.map((ac) => (
                      <div key={ac.ac_id} className="rounded border p-2.5 text-xs space-y-0.5">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold">{ac.ac_id}</span>
                          <Badge variant="secondary">{ac.verification_method}</Badge>
                        </div>
                        <div>
                          <strong>Given</strong> {ac.given_clause}
                        </div>
                        <div>
                          <strong>When</strong> {ac.when_clause}
                        </div>
                        <div>
                          <strong>Then</strong> {ac.then_clause}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                  <span>Confidence: {Math.round(r.confidence * 100)}%</span>
                  <span>Source Claims: {r.source_claim_ids.length}</span>
                  {r.blocking_conflict_ids.length > 0 && (
                    <span className="text-rose-600 font-medium">
                      Blocked by Conflicts: {r.blocking_conflict_ids.join(", ")}
                    </span>
                  )}
                  {r.blocking_gap_ids.length > 0 && (
                    <span className="text-amber-700 font-medium">
                      Blocked by Gaps: {r.blocking_gap_ids.join(", ")}
                    </span>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
          {reqs.length === 0 && (
            <Card>
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                No EARS requirements compiled yet. Click <strong>Synthesize EARS Specs</strong> above.
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="parking" className="space-y-3">
          {parkingLot.map((item) => (
            <Card key={item.item_id}>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm">
                    <span className="mr-2 font-mono text-xs text-muted-foreground">{item.item_id}</span>
                    {item.summary}
                  </CardTitle>
                  <Badge variant="secondary">{item.target_release}</Badge>
                </div>
                <CardDescription className="text-xs">
                  Charter Violation: {item.charter_violation_reason}
                </CardDescription>
              </CardHeader>
            </Card>
          ))}
          {parkingLot.length === 0 && (
            <Card>
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                <CheckCircle2 className="mx-auto mb-2 h-6 w-6 text-emerald-500" />
                No out-of-scope items logged in the Parking Lot yet.
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
