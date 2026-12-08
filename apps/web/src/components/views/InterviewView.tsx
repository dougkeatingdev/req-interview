import type { Stakeholder } from "@req-elicit/shared";
import { Bot, Play, Send, Square, User, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { type SessionWithBudget, api } from "@/lib/api";

interface Props {
  projectId: string;
  onRefresh: () => void;
}

const QUICK_REPLIES = [
  {
    label: "Concrete Metric (Resolved)",
    text: "Under peak load of 500 concurrent users, the API must respond within 350 ms at p95 and maintain 99.95% availability.",
  },
  {
    label: "Vague Answer (Triggers Probe)",
    text: "It just needs to be really fast, scalable, and user-friendly for field staff.",
  },
  {
    label: "Wrong SME (Deflects)",
    text: "That's not my area—you should ask Security Architect about authentication and token TTL.",
  },
  {
    label: "Emergent GDPR Scope",
    text: "Also note we store EU personal data so GDPR data residency and 30-day deletion SLAs apply.",
  },
  {
    label: "Out-of-Scope Wishlist",
    text: "We should also add an AI chatbot and gamification badges for technicians.",
  },
];

export function InterviewView({ projectId, onRefresh }: Props) {
  const [stakeholders, setStakeholders] = useState<Stakeholder[]>([]);
  const [sessions, setSessions] = useState<SessionWithBudget[]>([]);
  const [activeSession, setActiveSession] = useState<SessionWithBudget | null>(null);
  const [selectedSmeId, setSelectedSmeId] = useState("");
  const [channelMode, setChannelMode] = useState<"live_chat" | "async_thread" | "live_voice">("live_chat");
  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);

  const load = async () => {
    const [sRes, iRes] = await Promise.all([
      api.listStakeholders(projectId),
      api.listInterviews(projectId),
    ]);
    setStakeholders(sRes.stakeholders);
    setSessions(iRes.sessions);
    if (!selectedSmeId && sRes.stakeholders.length > 0) {
      setSelectedSmeId(sRes.stakeholders[1]?.stakeholder_id ?? sRes.stakeholders[0]!.stakeholder_id);
    }
    if (!activeSession && iRes.sessions.length > 0) {
      setActiveSession(iRes.sessions[0]!);
    }
  };

  useEffect(() => {
    setActiveSession(null);
    load();
  }, [projectId]);

  const handleStart = async () => {
    if (!selectedSmeId) return;
    setSending(true);
    try {
      const res = await api.startInterview(projectId, {
        stakeholder_id: selectedSmeId,
        channel_mode: channelMode,
      });
      const combined: SessionWithBudget = { ...res.session, budget_metrics: res.budget_metrics };
      setActiveSession(combined);
      await load();
      onRefresh();
    } finally {
      setSending(false);
    }
  };

  const handleReply = async (textOverride?: string) => {
    const msg = (textOverride ?? replyText).trim();
    if (!activeSession || !msg || activeSession.session_closed) return;
    setSending(true);
    try {
      const res = await api.replyInterview(activeSession.session_id, msg);
      setActiveSession({ ...res.session, budget_metrics: res.budget_metrics });
      setReplyText("");
      await load();
      onRefresh();
    } finally {
      setSending(false);
    }
  };

  const handleEnd = async () => {
    if (!activeSession || activeSession.session_closed) return;
    setSending(true);
    try {
      const res = await api.endInterview(activeSession.session_id);
      setActiveSession({ ...res.session, budget_metrics: res.budget_metrics });
      await load();
      onRefresh();
    } finally {
      setSending(false);
    }
  };

  const phaseBadge = (phase: string) => {
    if (phase === "explore") return "success";
    if (phase === "converge") return "warning";
    return "danger";
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">Adaptive Interview Studio</h2>
          <p className="text-sm text-muted-foreground">
            Dual-loop elicitation runtime: sub-2s micro-adaptation (Turn Classifier + Budget Controller) + async outbox extraction.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="h-9 rounded-md border bg-background px-3 text-sm"
            value={selectedSmeId}
            onChange={(e) => setSelectedSmeId(e.target.value)}
          >
            {stakeholders.map((s) => (
              <option key={s.stakeholder_id} value={s.stakeholder_id}>
                {s.name} ({s.role})
              </option>
            ))}
          </select>
          <select
            className="h-9 rounded-md border bg-background px-3 text-sm"
            value={channelMode}
            onChange={(e) => setChannelMode(e.target.value as typeof channelMode)}
          >
            <option value="live_chat">Live Chat</option>
            <option value="async_thread">Async Thread (Slack/Teams)</option>
            <option value="live_voice">Live Voice</option>
          </select>
          <Button size="sm" disabled={sending || !selectedSmeId} onClick={handleStart}>
            <Play className="h-4 w-4" /> Start New Interview
          </Button>
        </div>
      </div>

      {/* Session Selector Pills */}
      {sessions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {sessions.map((s) => (
            <button
              key={s.session_id}
              type="button"
              onClick={() => setActiveSession(s)}
              className={`rounded-md border px-3 py-1 text-xs font-medium cursor-pointer ${
                activeSession?.session_id === s.session_id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-card hover:bg-muted"
              }`}
            >
              {s.session_id} • {s.stakeholder_name} ({s.session_closed ? "Closed" : "Active"})
            </button>
          ))}
        </div>
      )}

      {!activeSession ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            Select a stakeholder above and click <strong>Start New Interview</strong> to launch the adaptive Mastra interview loop.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-3">
          {/* Chat Pane */}
          <Card className="flex flex-col lg:col-span-2">
            <CardHeader className="border-b pb-3">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-base">
                    {activeSession.session_id} — {activeSession.stakeholder_name} ({activeSession.stakeholder_role})
                  </CardTitle>
                  <CardDescription>
                    Channel: {activeSession.budget.channel_mode} • Active Gap:{" "}
                    <span className="font-mono">{activeSession.active_gap_id ?? "None"}</span>
                  </CardDescription>
                </div>
                {!activeSession.session_closed && (
                  <Button variant="outline" size="sm" disabled={sending} onClick={handleEnd}>
                    <Square className="h-3.5 w-3.5" /> Wrap Up
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col gap-4 pt-4">
              <div className="max-h-[420px] space-y-3 overflow-y-auto pr-1">
                {activeSession.transcript.map((turn) => (
                  <div
                    key={turn.turn_id}
                    className={`flex gap-3 ${turn.speaker === "stakeholder" ? "justify-end" : "justify-start"}`}
                  >
                    {turn.speaker === "agent" && (
                      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                        <Bot className="h-4 w-4" />
                      </div>
                    )}
                    <div
                      className={`max-w-[82%] rounded-xl px-3.5 py-2.5 text-sm whitespace-pre-line ${
                        turn.speaker === "stakeholder"
                          ? "bg-primary text-primary-foreground"
                          : "border bg-muted/40 text-foreground"
                      }`}
                    >
                      <div>{turn.text}</div>
                      <div className="mt-1.5 flex items-center gap-2 text-[10px] opacity-75">
                        {turn.target_gap_id && <span className="font-mono">{turn.target_gap_id}</span>}
                        {turn.outcome && <Badge variant="secondary">{turn.outcome}</Badge>}
                      </div>
                    </div>
                    {turn.speaker === "stakeholder" && (
                      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
                        <User className="h-4 w-4" />
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {!activeSession.session_closed && (
                <div className="space-y-2.5 border-t pt-3">
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_REPLIES.map((qr) => (
                      <button
                        key={qr.label}
                        type="button"
                        disabled={sending}
                        onClick={() => handleReply(qr.text)}
                        className="rounded-md border bg-muted/40 px-2 py-1 text-[11px] hover:bg-muted cursor-pointer"
                      >
                        <Zap className="mr-1 inline h-3 w-3 text-primary" />
                        {qr.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <Textarea
                      rows={2}
                      placeholder="Reply as the stakeholder (press Send to trigger live Turn Classifier + Async Outbox)..."
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleReply();
                        }
                      }}
                    />
                    <Button disabled={sending || !replyText.trim()} onClick={() => handleReply()}>
                      <Send className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Live Micro-Adaptation Telemetry */}
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">Budget & Fatigue Controller</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Budget Phase</span>
                  <Badge variant={phaseBadge(activeSession.budget_metrics.phase)}>
                    {activeSession.budget_metrics.phase.toUpperCase()}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Turn Strategy</span>
                  <Badge variant="outline">{activeSession.active_strategy}</Badge>
                </div>
                <div>
                  <div className="mb-1 flex justify-between text-muted-foreground">
                    <span>Remaining Budget</span>
                    <span className="font-mono">
                      {Math.round(activeSession.budget_metrics.remaining_ratio * 100)}%
                    </span>
                  </div>
                  <Progress value={Math.round(activeSession.budget_metrics.remaining_ratio * 100)} />
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div className="rounded border p-2">
                    <div className="text-muted-foreground">SME Turns</div>
                    <div className="font-mono text-sm font-semibold">
                      {activeSession.budget.sme_turns_used} / {activeSession.budget.max_sme_turns}
                    </div>
                  </div>
                  <div className="rounded border p-2">
                    <div className="text-muted-foreground">Fatigue Streak</div>
                    <div className="font-mono text-sm font-semibold">
                      {activeSession.budget.consecutive_fatigue_turns} / 2
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            {activeSession.last_classification && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Last Turn Classification</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <Badge variant="info">{activeSession.last_classification.primary_outcome}</Badge>
                    <span className="font-mono text-muted-foreground">
                      completeness: {Math.round(activeSession.last_classification.active_gap_completeness * 100)}%
                    </span>
                  </div>
                  <p className="text-muted-foreground">{activeSession.last_classification.reasoning}</p>
                  {activeSession.last_classification.ambiguous_terms.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {activeSession.last_classification.ambiguous_terms.map((t) => (
                        <Badge key={t} variant="warning">
                          vague: {t}
                        </Badge>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">
                  Session Buffers ({activeSession.buffered_claims.length} claims, {activeSession.buffered_leads.length} leads)
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {activeSession.buffered_claims.slice(-3).map((c) => (
                  <div key={c.draft_id} className="rounded border bg-muted/30 p-2">
                    <div className="font-mono text-[10px] text-muted-foreground">{c.taxonomy}</div>
                    <div className="mt-0.5 line-clamp-2">{c.proposition}</div>
                  </div>
                ))}
                {activeSession.buffered_leads.map((l, i) => (
                  <div key={i} className="rounded border border-amber-200 bg-amber-50/50 p-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">{l.entity_name}</span>
                      <Badge variant={l.in_charter_likely ? "info" : "danger"}>
                        {l.in_charter_likely ? "In Charter" : "Parking Lot"}
                      </Badge>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
