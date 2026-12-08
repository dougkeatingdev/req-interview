import type { GraphEdge } from "@req-elicit/shared";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/lib/api";

interface GraphNode {
  id: string;
  label: string;
  subgraph: string;
  title: string;
  meta: Record<string, unknown>;
}

const SUBGRAPH_COLOR: Record<string, "info" | "success" | "warning" | "secondary"> = {
  Evidence: "secondary",
  Domain: "info",
  Epistemic: "warning",
  Specification: "success",
};

export function GraphView({ projectId }: { projectId: string }) {
  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [subgraphFilter, setSubgraphFilter] = useState<string>("ALL");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  useEffect(() => {
    api.getGraph(projectId).then((res) => {
      setNodes(res.nodes);
      setEdges(res.edges);
      setSelectedNodeId(res.nodes[0]?.id ?? null);
    });
  }, [projectId]);

  const filteredNodes =
    subgraphFilter === "ALL" ? nodes : nodes.filter((n) => n.subgraph === subgraphFilter);
  const selectedNode = nodes.find((n) => n.id === selectedNodeId) ?? null;
  const connectedEdges = selectedNode
    ? edges.filter((e) => e.source_id === selectedNode.id || e.target_id === selectedNode.id)
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">4-Subgraph Knowledge Graph Explorer</h2>
          <p className="text-sm text-muted-foreground">
            Strict separation across Evidence, Domain, Epistemic, and Specification sub-graphs with bi-temporal edges.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {["ALL", "Evidence", "Domain", "Epistemic", "Specification"].map((sg) => (
            <button
              key={sg}
              type="button"
              onClick={() => setSubgraphFilter(sg)}
              className={`rounded-md border px-3 py-1 text-xs font-medium cursor-pointer ${
                subgraphFilter === sg
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-card hover:bg-muted"
              }`}
            >
              {sg} (
              {sg === "ALL" ? nodes.length : nodes.filter((n) => n.subgraph === sg).length})
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">
              Graph Nodes ({filteredNodes.length}) • Typed Edges ({edges.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="grid max-h-[540px] gap-2 overflow-y-auto sm:grid-cols-2">
            {filteredNodes.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => setSelectedNodeId(n.id)}
                className={`rounded-lg border p-3 text-left transition-colors cursor-pointer ${
                  selectedNodeId === n.id ? "border-primary bg-primary/5" : "hover:bg-muted/40"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge variant={SUBGRAPH_COLOR[n.subgraph] ?? "secondary"}>:{n.label}</Badge>
                  <span className="text-[10px] text-muted-foreground">{n.subgraph}</span>
                </div>
                <div className="mt-1.5 line-clamp-2 text-xs font-medium">{n.title}</div>
                <div className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                  {n.id}
                </div>
              </button>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Node Inspector & Provenance Edges</CardTitle>
            <CardDescription>
              {selectedNode ? `:${selectedNode.label} (${selectedNode.subgraph})` : "Select a node"}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-xs">
            {selectedNode && (
              <>
                <div>
                  <div className="font-semibold">{selectedNode.title}</div>
                  <div className="mt-1 font-mono text-[10px] text-muted-foreground break-all">
                    {selectedNode.id}
                  </div>
                </div>
                <div className="rounded-lg border bg-muted/30 p-2.5">
                  <div className="mb-1 font-semibold text-muted-foreground">Properties</div>
                  <pre className="overflow-x-auto text-[11px]">
                    {JSON.stringify(selectedNode.meta, null, 2)}
                  </pre>
                </div>
                <div className="space-y-2">
                  <div className="font-semibold text-muted-foreground">
                    Connected Edges ({connectedEdges.length})
                  </div>
                  <div className="max-h-[260px] space-y-1.5 overflow-y-auto">
                    {connectedEdges.map((e) => {
                      const outgoing = e.source_id === selectedNode.id;
                      return (
                        <div key={e.edge_id} className="rounded border p-2">
                          <div className="flex items-center justify-between">
                            <Badge variant="outline" className="font-mono text-[10px]">
                              {outgoing ? `-[:${e.edge_type}]->` : `<-[:${e.edge_type}]-`}
                            </Badge>
                            <span className="text-[10px] text-muted-foreground">
                              :{outgoing ? e.target_label : e.source_label}
                            </span>
                          </div>
                          <div className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                            {outgoing ? e.target_id : e.source_id}
                          </div>
                        </div>
                      );
                    })}
                    {connectedEdges.length === 0 && (
                      <p className="text-muted-foreground">No edges connected to this node.</p>
                    )}
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
