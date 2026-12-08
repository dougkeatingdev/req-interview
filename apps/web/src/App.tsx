import type { Project } from "@req-elicit/shared";
import {
  FileText,
  FlaskConical,
  GitBranch,
  Layers,
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  Plus,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { ConflictsView } from "@/components/views/ConflictsView";
import { EvalView } from "@/components/views/EvalView";
import { GapsView } from "@/components/views/GapsView";
import { GraphView } from "@/components/views/GraphView";
import { InterviewView } from "@/components/views/InterviewView";
import { OverviewView } from "@/components/views/OverviewView";
import { RequirementsView } from "@/components/views/RequirementsView";
import { Stage0View } from "@/components/views/Stage0View";
import { type ProjectSummary, api } from "@/lib/api";

const NAV_ITEMS = [
  { id: "overview", label: "Overview & Convergence", icon: LayoutDashboard },
  { id: "stage0", label: "Stage 0: Ingestion & Charter", icon: Layers },
  { id: "gaps", label: "Gap Ledger & Roster", icon: ListChecks },
  { id: "interviews", label: "Adaptive Interview Studio", icon: MessageSquare },
  { id: "conflicts", label: "Conflicts & Adjudication", icon: ShieldAlert },
  { id: "requirements", label: "EARS Specs & RTM", icon: FileText },
  { id: "graph", label: "Knowledge Graph", icon: GitBranch },
  { id: "eval", label: "Simulated SME Eval", icon: FlaskConical },
];

export function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>("");
  const [summary, setSummary] = useState<ProjectSummary | null>(null);
  const [activeTab, setActiveTab] = useState<string>("overview");
  const [llmMode, setLlmMode] = useState<string>("deterministic_local");
  const [showNewModal, setShowNewModal] = useState(false);
  const [newName, setNewName] = useState("");
  const [newBrief, setNewBrief] = useState("");
  const [busy, setBusy] = useState(false);

  const loadProjects = async (selectId?: string) => {
    const [pRes, hRes] = await Promise.all([api.listProjects(), api.health()]);
    setProjects(pRes.projects);
    setLlmMode(hRes.llm_mode);
    const nextId = selectId ?? activeProjectId ?? pRes.projects[0]?.project_id ?? "";
    if (nextId && pRes.projects.some((p) => p.project_id === nextId)) {
      setActiveProjectId(nextId);
    } else if (pRes.projects[0]) {
      setActiveProjectId(pRes.projects[0].project_id);
    }
  };

  const loadSummary = async (pid: string) => {
    if (!pid) return;
    const s = await api.getProject(pid);
    setSummary(s);
  };

  useEffect(() => {
    loadProjects();
  }, []);

  useEffect(() => {
    if (activeProjectId) {
      loadSummary(activeProjectId);
    }
  }, [activeProjectId]);

  const handleSeedDemo = async () => {
    setBusy(true);
    try {
      const res = await api.seedDemo();
      await loadProjects(res.project_id);
      setActiveTab("overview");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateProject = async () => {
    if (!newName.trim() || newBrief.trim().length < 20) return;
    setBusy(true);
    try {
      const res = await api.createProject(newName.trim(), newBrief.trim());
      setShowNewModal(false);
      setNewName("");
      setNewBrief("");
      await loadProjects(res.project.project_id);
      setActiveTab("stage0");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen bg-background">
      {/* Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r bg-card">
        <div className="p-4">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-bold leading-tight">ReqGraph AI</div>
              <div className="text-[11px] text-muted-foreground">Agentic Elicitation</div>
            </div>
          </div>

          <div className="mt-4 space-y-2">
            <label className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Active Project
            </label>
            <select
              className="h-9 w-full rounded-md border bg-background px-2.5 text-xs font-medium"
              value={activeProjectId}
              onChange={(e) => setActiveProjectId(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.project_id} value={p.project_id}>
                  {p.name}
                </option>
              ))}
            </select>
            <div className="flex gap-1.5">
              <Button
                variant="outline"
                size="sm"
                className="flex-1 text-xs"
                onClick={() => setShowNewModal(true)}
              >
                <Plus className="h-3.5 w-3.5" /> New
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="flex-1 text-xs"
                disabled={busy}
                onClick={handleSeedDemo}
              >
                Demo Seed
              </Button>
            </div>
          </div>
        </div>

        <Separator />

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t p-3 text-[11px] text-muted-foreground">
          <div className="flex items-center justify-between">
            <span>Mastra Engine</span>
            <Badge variant={llmMode === "live" ? "success" : "secondary"}>{llmMode}</Badge>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-6 lg:p-8">
        <div className="mx-auto max-w-6xl">
          {showNewModal && (
            <Card className="mb-6 border-primary/40">
              <CardHeader>
                <CardTitle className="text-base">Create New Requirements Project</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <Input
                  placeholder="Product / Initiative Name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                />
                <Textarea
                  rows={4}
                  placeholder="Paste 2–5 paragraph product brief describing objectives, target users, integrations, and explicit non-goals..."
                  value={newBrief}
                  onChange={(e) => setNewBrief(e.target.value)}
                />
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowNewModal(false)}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy || !newName.trim() || newBrief.trim().length < 20}
                    onClick={handleCreateProject}
                  >
                    Create & Run Stage 0
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {activeTab === "eval" ? (
            <EvalView />
          ) : !summary ? (
            <div className="py-20 text-center text-sm text-muted-foreground">
              Loading project workspace...
            </div>
          ) : (
            <>
              {activeTab === "overview" && (
                <OverviewView
                  summary={summary}
                  onNavigate={setActiveTab}
                  onRefresh={() => loadSummary(activeProjectId)}
                />
              )}
              {activeTab === "stage0" && (
                <Stage0View
                  projectId={activeProjectId}
                  charter={summary.charter}
                  onRefresh={() => loadSummary(activeProjectId)}
                />
              )}
              {activeTab === "gaps" && (
                <GapsView
                  projectId={activeProjectId}
                  onRefresh={() => loadSummary(activeProjectId)}
                />
              )}
              {activeTab === "interviews" && (
                <InterviewView
                  projectId={activeProjectId}
                  onRefresh={() => loadSummary(activeProjectId)}
                />
              )}
              {activeTab === "conflicts" && (
                <ConflictsView
                  projectId={activeProjectId}
                  onRefresh={() => loadSummary(activeProjectId)}
                />
              )}
              {activeTab === "requirements" && (
                <RequirementsView
                  projectId={activeProjectId}
                  onRefresh={() => loadSummary(activeProjectId)}
                />
              )}
              {activeTab === "graph" && <GraphView projectId={activeProjectId} />}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
export default App;
