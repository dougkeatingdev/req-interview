import type { CoverageMatrixSlot, DomainTrigger, ScopeCharter } from "@req-elicit/shared";
import { CheckCircle2, FileUp, Play, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";

const ALL_TRIGGERS: DomainTrigger[] = [
  "handles_pii_or_phi",
  "financial_transactions",
  "external_third_party_apis",
  "offline_or_mobile_usage",
  "high_concurrency_public",
  "safety_critical_operations",
  "regulated_compliance",
];

interface Props {
  projectId: string;
  charter: ScopeCharter | null;
  onRefresh: () => void;
}

export function Stage0View({ projectId, charter, onRefresh }: Props) {
  const [docs, setDocs] = useState<
    Array<{ doc_id: string; title: string; dominant_relevance_tier: string; relevance_score: number }>
  >([]);
  const [slots, setSlots] = useState<CoverageMatrixSlot[]>([]);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [selectedTriggers, setSelectedTriggers] = useState<string[]>(charter?.domain_triggers ?? []);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const [dRes, cRes] = await Promise.all([api.listDocuments(projectId), api.listCoverage(projectId)]);
    setDocs(dRes.documents);
    setSlots(cRes.slots);
  };

  useEffect(() => {
    load();
  }, [projectId]);

  useEffect(() => {
    if (charter) setSelectedTriggers(charter.domain_triggers);
  }, [charter]);

  const handleUpload = async () => {
    if (!title.trim() || !content.trim()) return;
    setBusy(true);
    try {
      await api.uploadDocument(projectId, title.trim(), content.trim());
      setTitle("");
      setContent("");
      await load();
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const handleOverride = async (docId: string, tier: string) => {
    await api.overrideDocTier(projectId, docId, tier);
    await load();
    onRefresh();
  };

  const handleApprove = async () => {
    setBusy(true);
    try {
      await api.approveStage0(projectId, { domain_triggers: selectedTriggers });
      await api.runStage0(projectId);
      await load();
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const toggleTrigger = (t: string) => {
    setSelectedTriggers((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
  };

  const tierVariant = (tier: string) => {
    if (tier === "authoritative") return "success";
    if (tier === "legacy_reference") return "warning";
    if (tier === "out_of_scope") return "danger";
    return "secondary";
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">Stage 0: Ingestion, Triage & PM Pre-Flight Gate</h2>
          <p className="text-sm text-muted-foreground">
            Quarantine noisy legacy artifacts as unverified assumptions and seed the ISO/IEC 25010:2023 Coverage Matrix.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await api.runStage0(projectId);
              await load();
              onRefresh();
              setBusy(false);
            }}
          >
            <Play className="h-4 w-4" /> Re-Run Stage 0 Triage
          </Button>
          <Button size="sm" disabled={busy} onClick={handleApprove}>
            <ShieldCheck className="h-4 w-4" />
            {charter?.approved_by_pm ? "Update & Re-Approve Charter" : "Approve Stage 0 Gate"}
          </Button>
        </div>
      </div>

      {/* Domain Triggers & Charter Controls */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>ISO/IEC 25010:2023 Domain Triggers</CardTitle>
              <CardDescription>
                Toggling triggers automatically adds or waives compliance, security, and reliability NFR families.
              </CardDescription>
            </div>
            {charter?.approved_by_pm && (
              <Badge variant="success" className="gap-1">
                <CheckCircle2 className="h-3 w-3" /> PM Pre-Flight Approved
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {ALL_TRIGGERS.map((t) => {
            const active = selectedTriggers.includes(t);
            return (
              <button
                key={t}
                type="button"
                onClick={() => toggleTrigger(t)}
                className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-muted-foreground hover:bg-muted"
                }`}
              >
                {t.replace(/_/g, " ")}
              </button>
            );
          })}
        </CardContent>
      </Card>

      {/* Document Upload + Relevance Triage Table */}
      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileUp className="h-4 w-4" /> Ingest Background Document
            </CardTitle>
            <CardDescription>
              Parsed into heading-contextualized spans, screened via Stage A/B relevance gating.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Input
              placeholder="Document title (e.g., Legacy_API_Spec_v2.md)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <Textarea
              rows={7}
              placeholder="Paste markdown, table, or specification text..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
            <Button className="w-full" disabled={busy || !title.trim() || !content.trim()} onClick={handleUpload}>
              Parse & Triage Document
            </Button>
          </CardContent>
        </Card>

        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle className="text-base">Background Corpus Relevance Triage ({docs.length})</CardTitle>
            <CardDescription>
              One-click tier overrides if the applicability judge misclassified a legacy or policy artifact.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {docs.map((doc) => (
              <div
                key={doc.doc_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
              >
                <div>
                  <div className="font-medium text-sm">{doc.title}</div>
                  <div className="mt-1 flex items-center gap-2">
                    <Badge variant={tierVariant(doc.dominant_relevance_tier)}>
                      {doc.dominant_relevance_tier}
                    </Badge>
                    <span className="font-mono text-xs text-muted-foreground">
                      score: {doc.relevance_score.toFixed(2)}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  {["authoritative", "legacy_reference", "tangential", "out_of_scope"].map((tier) => (
                    <Button
                      key={tier}
                      size="sm"
                      variant={doc.dominant_relevance_tier === tier ? "default" : "outline"}
                      className="h-7 px-2 text-[11px]"
                      onClick={() => handleOverride(doc.doc_id, tier)}
                    >
                      {tier.replace("_", " ")}
                    </Button>
                  ))}
                </div>
              </div>
            ))}
            {docs.length === 0 && (
              <p className="text-sm text-muted-foreground">No background documents ingested yet.</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Coverage Matrix */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Baseline Coverage Matrix ({slots.length} slots)</CardTitle>
          <CardDescription>
            Functional workflow skeleton + applicable ISO/IEC 25010:2023 NFR dimensions diffed against Stage 0 claims.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="pb-2 font-medium">Slot</th>
                  <th className="pb-2 font-medium">Target Entity</th>
                  <th className="pb-2 font-medium">Taxonomy</th>
                  <th className="pb-2 font-medium">Dimension</th>
                  <th className="pb-2 font-medium">Status</th>
                  <th className="pb-2 font-medium">Target Roles</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {slots.map((s) => (
                  <tr key={s.slot_id} className="hover:bg-muted/30">
                    <td className="py-2 font-mono">{s.slot_id}</td>
                    <td className="py-2 font-medium">{s.target_entity_name}</td>
                    <td className="py-2 font-mono text-[11px]">{s.taxonomy}</td>
                    <td className="py-2">{s.dimension.replace(/_/g, " ")}</td>
                    <td className="py-2">
                      <Badge
                        variant={
                          s.status === "authoritative_complete"
                            ? "success"
                            : s.status === "legacy_only"
                              ? "warning"
                              : s.status === "conflicting_docs"
                                ? "danger"
                                : "secondary"
                        }
                      >
                        {s.status}
                      </Badge>
                    </td>
                    <td className="py-2 text-muted-foreground">{s.default_target_roles.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
