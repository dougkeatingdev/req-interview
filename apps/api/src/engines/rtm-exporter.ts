import type { StateRepository } from "../db/repository.ts";

export interface RTMRow {
  req_id: string;
  req_type: string;
  taxonomy: string;
  priority: string;
  status: string;
  ears_pattern: string;
  ears_statement: string;
  confidence: number;
  constrained_entities: string[];
  acceptance_criteria: Array<{
    ac_id: string;
    given: string;
    when: string;
    then: string;
    method: string;
  }>;
  provenance_trail: Array<{
    claim_id: string;
    source_label: string;
    source_ref: string;
    quote: string;
    adjudication_decision: string | null;
  }>;
}

export function buildRtmRows(repo: StateRepository, projectId: string): RTMRow[] {
  const reqs = repo.listRequirements(projectId).filter((r) => r.status !== "deprecated");
  const entityMap = new Map(repo.listDomainEntities(projectId).map((e) => [e.entity_id, e.canonical_name]));
  const claimMap = new Map(repo.listClaims(projectId, true).map((c) => [c.claim_id, c]));
  const stakeholderMap = new Map(
    repo.listStakeholders(projectId).map((s) => [s.stakeholder_id, `${s.name} (${s.role})`])
  );
  const docMap = new Map(repo.listDocuments(projectId).map((d) => [d.doc_id, d.title]));
  const conflicts = repo.listConflicts(projectId);

  const decisionByClaim = new Map<string, string>();
  for (const k of conflicts) {
    if (k.decision) {
      for (const pos of k.positions) {
        for (const cid of pos.claim_ids) {
          decisionByClaim.set(cid, k.decision.decision_id);
        }
      }
      if (k.decision.compromise_claim_id) {
        decisionByClaim.set(k.decision.compromise_claim_id, k.decision.decision_id);
      }
    }
  }

  return reqs.map((r) => ({
    req_id: r.req_id,
    req_type: r.req_type,
    taxonomy: r.taxonomy,
    priority: r.priority,
    status: r.status,
    ears_pattern: r.ears_pattern,
    ears_statement: r.ears_statement ?? "",
    confidence: r.confidence,
    constrained_entities: r.constrained_entity_ids.map((eid) => entityMap.get(eid) ?? eid),
    acceptance_criteria: r.acceptance_criteria.map((ac) => ({
      ac_id: ac.ac_id,
      given: ac.given_clause,
      when: ac.when_clause,
      then: ac.then_clause,
      method: ac.verification_method,
    })),
    provenance_trail: r.source_claim_ids.flatMap((cid) => {
      const claim = claimMap.get(cid);
      if (!claim) return [];
      return claim.provenance.map((p) => ({
        claim_id: cid,
        source_label:
          (p.stakeholder_id ? stakeholderMap.get(p.stakeholder_id) : null) ??
          docMap.get(p.source_id) ??
          p.source_id,
        source_ref: p.span_or_turn_id,
        quote: p.verbatim_quote,
        adjudication_decision: decisionByClaim.get(cid) ?? null,
      }));
    }),
  }));
}

export function exportRtmMarkdown(repo: StateRepository, projectId: string): string {
  const project = repo.getProject(projectId);
  const charter = repo.getActiveScopeCharter(projectId);
  const rows = buildRtmRows(repo, projectId);
  const parkingLot = repo.listParkingLotItems(projectId);

  const lines: string[] = [
    `# Requirements Specification & Bidirectional Traceability Matrix`,
    ``,
    `**Project:** ${project?.name ?? projectId}`,
    `**Generated:** ${new Date().toISOString()}`,
    charter ? `**Scope Charter:** ${charter.charter_id} (v${charter.version}) — ${charter.product_name}` : "",
    ``,
    `## Requirements (${rows.length})`,
    ``,
  ];

  for (const row of rows) {
    lines.push(`### ${row.req_id} [${row.priority.toUpperCase()}] — ${row.taxonomy} (${row.status})`);
    lines.push(`> ${row.ears_statement}`);
    lines.push(``);
    lines.push(`- **Pattern:** \`${row.ears_pattern}\` | **Confidence:** ${(row.confidence * 100).toFixed(0)}%`);
    lines.push(`- **Entities:** ${row.constrained_entities.join(", ")}`);
    if (row.acceptance_criteria.length > 0) {
      lines.push(`- **Acceptance Criteria:**`);
      for (const ac of row.acceptance_criteria) {
        lines.push(
          `  - \`${ac.ac_id}\` (${ac.method}): **Given** ${ac.given}, **When** ${ac.when}, **Then** ${ac.then}`
        );
      }
    }
    if (row.provenance_trail.length > 0) {
      lines.push(`- **Provenance Trail:**`);
      for (const p of row.provenance_trail) {
        const dec = p.adjudication_decision ? ` [Decision: ${p.adjudication_decision}]` : "";
        lines.push(`  - *${p.source_label}* (\`${p.source_ref}\`)${dec}: "${p.quote}"`);
      }
    }
    lines.push(``);
  }

  if (parkingLot.length > 0) {
    lines.push(`## Parking Lot / Out-of-Scope Backlog (${parkingLot.length})`);
    lines.push(``);
    for (const item of parkingLot) {
      lines.push(`- **${item.item_id}** (${item.target_release}): ${item.summary} — *Reason: ${item.charter_violation_reason}*`);
    }
  }

  return lines.join("\n");
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function exportRtmReqIfXml(repo: StateRepository, projectId: string): string {
  const project = repo.getProject(projectId);
  const rows = buildRtmRows(repo, projectId);
  const now = new Date().toISOString();

  const specObjects = rows
    .map(
      (r) => `      <SPEC-OBJECT IDENTIFIER="${escapeXml(r.req_id)}" LAST-CHANGE="${now}">
        <VALUES>
          <ATTRIBUTE-VALUE-STRING THE-VALUE="${escapeXml(r.ears_statement)}" />
          <ATTRIBUTE-VALUE-STRING THE-VALUE="${escapeXml(r.taxonomy)}" />
          <ATTRIBUTE-VALUE-STRING THE-VALUE="${escapeXml(r.priority)}" />
          <ATTRIBUTE-VALUE-STRING THE-VALUE="${escapeXml(r.status)}" />
        </VALUES>
      </SPEC-OBJECT>`
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<REQ-IF xmlns="http://www.omg.org/spec/ReqIF/20110401/reqif.xsd">
  <THE-HEADER>
    <REQ-IF-HEADER IDENTIFIER="HDR-${escapeXml(projectId)}">
      <CREATION-TIME>${now}</CREATION-TIME>
      <TITLE>${escapeXml(project?.name ?? projectId)} - EARS Specification</TITLE>
    </REQ-IF-HEADER>
  </THE-HEADER>
  <CORE-CONTENT>
    <REQ-IF-CONTENT>
      <SPEC-OBJECTS>
${specObjects}
      </SPEC-OBJECTS>
    </REQ-IF-CONTENT>
  </CORE-CONTENT>
</REQ-IF>`;
}
