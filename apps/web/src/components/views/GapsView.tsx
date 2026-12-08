import type { KnowledgeGap, Stakeholder } from "@req-elicit/shared";
import { Ban, Calendar, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";

interface Props {
  projectId: string;
  onRefresh: () => void;
}

export function GapsView({ projectId, onRefresh }: Props) {
  const [gaps, setGaps] = useState<KnowledgeGap[]>([]);
  const [stakeholders, setStakeholders] = useState<Stakeholder[]>([]);
  const [selectedSmeId, setSelectedSmeId] = useState<string>("");
  const [agenda, setAgenda] = useState<KnowledgeGap[]>([]);
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState("");
  const [newDept, setNewDept] = useState("Engineering");

  const load = async () => {
    const [gRes, sRes] = await Promise.all([
      api.listGaps(projectId),
      api.listStakeholders(projectId),
    ]);
    setGaps(gRes.gaps);
    setStakeholders(sRes.stakeholders);
    if (!selectedSmeId && sRes.stakeholders.length > 0) {
      setSelectedSmeId(sRes.stakeholders[0]!.stakeholder_id);
    }
  };

  useEffect(() => {
    load();
  }, [projectId]);

  useEffect(() => {
    if (!selectedSmeId) return;
    api.getStakeholderAgenda(projectId, selectedSmeId).then((r) => setAgenda(r.agenda));
  }, [projectId, selectedSmeId, gaps]);

  const handleWaive = async (gapId: string) => {
    await api.waiveGap(projectId, gapId, "Explicitly waived by Project Lead as not applicable for Release 1.");
    await load();
    onRefresh();
  };

  const handleAddSme = async () => {
    if (!newName.trim() || !newRole.trim()) return;
    await api.createStakeholder(projectId, {
      name: newName.trim(),
      role: newRole.trim(),
      department: newDept.trim() || "Engineering",
      channel_preference: "web",
      can_adjudicate: false,
    });
    setNewName("");
    setNewRole("");
    await load();
    onRefresh();
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold">Dynamic Gap Ledger & Stakeholder Routing</h2>
        <p className="text-sm text-muted-foreground">
          First-class unknowns scored by Value of Information (VOI), ordered by hard DAG dependencies, and routed to SMEs.
        </p>
      </div>

      <Tabs defaultValue="ledger">
        <TabsList>
          <TabsTrigger value="ledger">Gap Ledger ({gaps.length})</TabsTrigger>
          <TabsTrigger value="roster">Stakeholder Roster & Top-K Agenda ({stakeholders.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="ledger" className="space-y-3">
          {gaps.map((g) => (
            <Card key={g.gap_id}>
              <CardContent className="flex flex-wrap items-start justify-between gap-4 p-4">
                <div className="space-y-1.5 max-w-3xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="font-mono">
                      {g.gap_id}
                    </Badge>
                    <Badge
                      variant={
                        g.status === "resolved"
                          ? "success"
                          : g.status === "waived_out_of_scope"
                            ? "secondary"
                            : g.status === "partially_answered"
                              ? "warning"
                              : "info"
                      }
                    >
                      {g.status}
                    </Badge>
                    <Badge variant="secondary" className="font-mono text-[11px]">
                      VOI {(g.voi_score ?? 0).toFixed(2)}
                    </Badge>
                    <span className="font-mono text-xs text-muted-foreground">{g.taxonomy}</span>
                    {g.legacy_assumption_claim_id && (
                      <Badge variant="warning">Confirmation Prompt</Badge>
                    )}
                  </div>
                  <div className="font-semibold text-sm">{g.title}</div>
                  <p className="text-xs text-muted-foreground">{g.draft_question}</p>
                  <div className="flex flex-wrap gap-3 pt-1 text-[11px] text-muted-foreground">
                    <span>Roles: {g.target_roles.join(", ")}</span>
                    <span>
                      Probes: {g.probe_count}/{g.max_probe_depth}
                    </span>
                    {g.depends_on_gap_ids.length > 0 && (
                      <span className="text-amber-700">
                        Depends on: {g.depends_on_gap_ids.join(", ")}
                      </span>
                    )}
                    {g.blocks_gap_ids.length > 0 && (
                      <span>Unblocks: {g.blocks_gap_ids.join(", ")}</span>
                    )}
                  </div>
                </div>
                {(g.status === "open" || g.status === "partially_answered") && (
                  <Button variant="outline" size="sm" onClick={() => handleWaive(g.gap_id)}>
                    <Ban className="h-3.5 w-3.5" /> Waive N/A
                  </Button>
                )}
              </CardContent>
            </Card>
          ))}
        </TabsContent>

        <TabsContent value="roster" className="grid gap-6 lg:grid-cols-5">
          <div className="space-y-4 lg:col-span-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Stakeholder Roster</CardTitle>
                <CardDescription>Select an SME to preview their unblocked Top-K agenda.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {stakeholders.map((s) => (
                  <button
                    key={s.stakeholder_id}
                    type="button"
                    onClick={() => setSelectedSmeId(s.stakeholder_id)}
                    className={`w-full rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                      selectedSmeId === s.stakeholder_id
                        ? "border-primary bg-primary/5"
                        : "hover:bg-muted/50"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-sm">{s.name}</span>
                      <Badge variant="outline">{s.channel_preference}</Badge>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {s.role} • {s.department}
                    </div>
                  </button>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <UserPlus className="h-4 w-4" /> Add Stakeholder
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5">
                <Input placeholder="Full name" value={newName} onChange={(e) => setNewName(e.target.value)} />
                <Input
                  placeholder="Role (e.g., Compliance, Mobile Lead)"
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value)}
                />
                <Input placeholder="Department" value={newDept} onChange={(e) => setNewDept(e.target.value)} />
                <Button className="w-full" size="sm" onClick={handleAddSme}>
                  Add to Roster
                </Button>
              </CardContent>
            </Card>
          </div>

          <Card className="lg:col-span-3">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Calendar className="h-4 w-4" /> Top-K Unblocked Interview Agenda ({agenda.length})
              </CardTitle>
              <CardDescription>
                Deterministically computed from VOI score, DAG dependencies, probe caps, and SME exclusions.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {agenda.map((g, idx) => (
                <div key={g.gap_id} className="rounded-lg border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-sm">
                      {idx + 1}. {g.title}
                    </span>
                    <Badge variant="info">VOI {(g.voi_score ?? 0).toFixed(2)}</Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">{g.draft_question}</p>
                </div>
              ))}
              {agenda.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No open unblocked gaps currently match this stakeholder's role.
                </p>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
