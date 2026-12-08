# ReqGraph AI — Agentic Requirements Elicitation System

Full-stack TypeScript implementation of the stateful, graph-backed **AI Requirements Elicitation Architecture** built with **Bun**, **Hono**, **Mastra**, **SQLite (`bun:sqlite`)**, and **React + shadcn/ui + Vite**.

## Architecture Overview

| Layer | Implementation |
| --- | --- |
| **Canonical Schemas** (`packages/shared`) | Zod schemas enforcing write-time domain invariants: `Claim` (corroboration rule), `KnowledgeGap` (VOI computation + lifecycle invariants), `Conflict` & `AdjudicationDecision`, `EARSRequirement` (deterministic grammar renderer + approval quality gate), `ScopeCharter`, `InterviewState`, `DecisionBrief`, and 4-subgraph Knowledge Graph ontology. |
| **Canonical State & 4-Subgraph Store** (`apps/api/src/db`) | Bun SQLite transactional store + typed adjacency graph (`Evidence`, `Domain`, `Epistemic`, `Specification`), bi-temporal metadata (`recorded_at`, `invalidated_at`), vector cosine retrieval, and transactional outbox (`outbox_events`). |
| **Deterministic Core Engines** (`apps/api/src/engines`) | Stage 2.2 Numeric & Interval Solver (`numeric-solver.ts`), ISO/IEC/IEEE 29148 & INCOSE Ambiguity Linter (`linter.ts`), 6-Gate Convergence Evaluator (`convergence.ts`), ISO/IEC 25010:2023 Coverage Matrix & Gap Ledger Seeder (`gap-seeder.ts`), Layout-Aware Chunker (`document-parser.ts`), and Bidirectional RTM Exporter (`rtm-exporter.ts` — Markdown, ReqIF XML, JSON). |
| **Mastra Multi-Agent Orchestrator** (`apps/api/src/mastra`) | 7 specialized Mastra agents with two-tier model routing (`MODEL_FAST` / `MODEL_MID`, plus zero-config deterministic local fallback) and 5 workflows: Stage 0 Ingestion, Adaptive Interviewer (7-node dual-loop + `BudgetPhase` controller), Async Outbox Workers (Claim Extractor + Conflict Detector + Macro-Consolidator), EARS Synthesizer, and HITL Adjudication. |
| **Hono API & Eval Harness** (`apps/api/src`) | Full REST API (`app.ts`) + leakage-proof `ConstrainedSMESimulator` and Hungarian maximum-weight bipartite matcher (`eval/`). |
| **React + shadcn/ui + Vite UI** (`apps/web`) | 8 interactive workspaces: Overview & 6-Gate Convergence Scorecard, Stage 0 Ingestion & Charter Gate, Gap Ledger & Top-K SME Agenda, Adaptive Interview Studio, Conflicts & HITL Decision Brief Workbench (with live ISO 29148 lint preview), EARS Specs & RTM Export, 4-Subgraph Knowledge Graph Explorer, and Simulated SME Eval Harness. |

## Quick Start

```bash
# 1. Install dependencies
bun install

# 2. Start the Hono + Mastra API (port 3001 — auto-seeds a demo project on first boot)
bun run --cwd apps/api dev

# 3. In a second terminal, start the React + Vite UI (port 5173, proxies /api -> 3001)
bun run --cwd apps/web dev
```

### LLM Configuration
By default (`LLM_MODE=auto`), the system runs in **deterministic local mode** if no `OPENAI_API_KEY` is set—so every workflow, interview, conflict adjudication, EARS synthesis, and evaluation benchmark works immediately out-of-the-box.

To enable live LLM inference via Mastra agents, copy `.env.example` to `.env` and set `OPENAI_API_KEY` (and optionally `MODEL_FAST` / `MODEL_MID`).

### Running Tests & Builds

```bash
# Run unit, integration, and Simulated SME evaluation tests
bun test apps/api/tests/system.test.ts

# Build frontend production bundle
bun run --cwd apps/web build
```
