import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function createDatabase(dbPath = process.env.DATABASE_PATH ?? "./data/req-elicit.db"): Database {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      project_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      product_brief TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'stage0_draft',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scope_charters (
      charter_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      approved_by_pm INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS documents (
      doc_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      file_hash TEXT NOT NULL,
      doc_type TEXT NOT NULL DEFAULT 'text',
      dominant_relevance_tier TEXT NOT NULL DEFAULT 'tangential',
      relevance_score REAL NOT NULL DEFAULT 0,
      raw_content TEXT NOT NULL,
      ingested_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS document_spans (
      span_id TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      relevance_tier TEXT NOT NULL DEFAULT 'tangential',
      applicability_score REAL NOT NULL DEFAULT 0,
      temporal_signal TEXT NOT NULL DEFAULT 'unknown',
      text_hash TEXT NOT NULL,
      embedding_json TEXT,
      data_json TEXT NOT NULL,
      assessment_json TEXT,
      FOREIGN KEY (doc_id) REFERENCES documents(doc_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stakeholders (
      stakeholder_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      department TEXT NOT NULL,
      channel_preference TEXT NOT NULL DEFAULT 'web',
      can_adjudicate INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS domain_entities (
      entity_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      label TEXT NOT NULL,
      canonical_name TEXT NOT NULL,
      criticality TEXT NOT NULL DEFAULT 'core',
      is_verified INTEGER NOT NULL DEFAULT 0,
      embedding_json TEXT,
      data_json TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS coverage_slots (
      slot_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      target_entity_id TEXT NOT NULL,
      taxonomy TEXT NOT NULL,
      dimension TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'uncovered',
      data_json TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS claims (
      claim_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      taxonomy TEXT NOT NULL,
      aspect TEXT NOT NULL,
      epistemic_status TEXT NOT NULL,
      in_charter_scope INTEGER NOT NULL DEFAULT 1,
      invalidated_at TEXT,
      embedding_json TEXT,
      data_json TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS knowledge_gaps (
      gap_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      taxonomy TEXT NOT NULL,
      origin TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      voi_score REAL NOT NULL,
      probe_count INTEGER NOT NULL DEFAULT 0,
      max_probe_depth INTEGER NOT NULL DEFAULT 2,
      data_json TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS conflicts (
      conflict_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      primary_entity_id TEXT NOT NULL,
      conflict_axis TEXT NOT NULL,
      severity TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      revision INTEGER NOT NULL DEFAULT 1,
      data_json TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS decision_briefs (
      brief_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      conflict_id TEXT NOT NULL,
      conflict_revision INTEGER NOT NULL,
      data_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS requirements (
      req_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      req_type TEXT NOT NULL,
      taxonomy TEXT NOT NULL,
      priority TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      lint_passed INTEGER NOT NULL DEFAULT 0,
      needs_recompile INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS parking_lot_items (
      item_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      proposed_by TEXT NOT NULL,
      charter_violation_reason TEXT NOT NULL,
      target_release TEXT NOT NULL DEFAULT 'Phase 2 / Backlog',
      created_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS interview_sessions (
      session_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      stakeholder_id TEXT NOT NULL,
      channel_mode TEXT NOT NULL DEFAULT 'live_chat',
      status TEXT NOT NULL DEFAULT 'active',
      state_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS graph_edges (
      edge_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_label TEXT NOT NULL,
      edge_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      target_label TEXT NOT NULL,
      properties_json TEXT NOT NULL DEFAULT '{}',
      recorded_at TEXT NOT NULL,
      invalidated_at TEXT,
      FOREIGN KEY (project_id) REFERENCES projects(project_id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS outbox_events (
      event_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      processed_at TEXT,
      error_message TEXT
    );

    CREATE TABLE IF NOT EXISTS sequences (
      seq_key TEXT PRIMARY KEY,
      current_val INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS eval_runs (
      run_id TEXT PRIMARY KEY,
      scenario_id TEXT NOT NULL,
      scorecard_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_edges_project_source ON graph_edges(project_id, source_id, edge_type);
    CREATE INDEX IF NOT EXISTS idx_edges_project_target ON graph_edges(project_id, target_id, edge_type);
    CREATE INDEX IF NOT EXISTS idx_claims_project_aspect ON claims(project_id, aspect, epistemic_status);
    CREATE INDEX IF NOT EXISTS idx_gaps_project_status ON knowledge_gaps(project_id, status, voi_score DESC);
    CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox_events(status, created_at);
  `);

  return db;
}
