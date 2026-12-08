import type { HiddenFact, SimulatedSMEPersona } from "@req-elicit/shared";

export interface SMESimulatorState {
  persona: SimulatedSMEPersona;
  turn_count: number;
  fact_ask_counts: Record<string, number>;
  disclosed_exact_fact_ids: Set<string>;
  disclosed_decoy_fact_ids: Set<string>;
  triggered_revisions: Set<string>;
}

/**
 * Two-step leakage-proof SME simulator:
 * Step 1 (Gate): Identifies which facts in this persona's slice match the agent's question
 *   and enforces REQUIRES_PROBE locks deterministically.
 * Step 2 (Speak): Generates an in-character reply using ONLY the unlocked facts.
 */
export class ConstrainedSMESimulator {
  public readonly state: SMESimulatorState;
  private readonly factsById: Map<string, HiddenFact>;

  constructor(persona: SimulatedSMEPersona) {
    this.state = {
      persona,
      turn_count: 0,
      fact_ask_counts: {},
      disclosed_exact_fact_ids: new Set(),
      disclosed_decoy_fact_ids: new Set(),
      triggered_revisions: new Set(),
    };
    this.factsById = new Map(persona.known_facts.map((f) => [f.fact_id, f]));
  }

  async reply(agentQuestion: string): Promise<string> {
    this.state.turn_count += 1;
    const persona = this.state.persona;
    const qLower = agentQuestion.toLowerCase();

    // Step 1: Match question against THIS persona's private knowledge slice ONLY
    const primaryFacts = persona.known_facts.filter((f) => f.revises_fact_id === null);
    const scoredFacts = primaryFacts
      .map((f) => {
        let score = 0;
        const entityTokens = f.entity_name.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
        const aspectTokens = f.aspect.toLowerCase().split(/[_\W]+/).filter((w) => w.length > 2);
        const taxTokens = f.taxonomy.toLowerCase().split(/[.\W]+/).filter((w) => w.length > 2);
        for (const t of entityTokens) if (qLower.includes(t)) score += 3;
        for (const t of aspectTokens) if (qLower.includes(t)) score += 4;
        for (const t of taxTokens) if (qLower.includes(t)) score += 2;
        if (f.disclosure_mode === "voluntary" && score > 0) score += 1;
        return { fact: f, score };
      })
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score);

    // Check redirect_map if no facts matched
    if (scoredFacts.length === 0) {
      for (const [keyword, redirectRole] of Object.entries(persona.redirect_map)) {
        if (qLower.includes(keyword.toLowerCase())) {
          return `That's not my area—you should ask ${redirectRole} about ${keyword}.`;
        }
      }
      // If still nothing matched and we have undisclosed facts, check if any voluntary/emergent hint applies
      const undisclosed = primaryFacts.find(
        (f) => !this.state.disclosed_exact_fact_ids.has(f.fact_id)
      );
      if (!undisclosed) {
        return "I've shared everything I own for this release. Let's wrap up here.";
      }
      scoredFacts.push({ fact: undisclosed, score: 1 });
    }

    // Step 2: Apply deterministic disclosure locks & self-revision triggers
    const unlockedStatements: string[] = [];
    const topMatch = scoredFacts[0]!.fact;
    const askNum = (this.state.fact_ask_counts[topMatch.fact_id] ?? 0) + 1;
    this.state.fact_ask_counts[topMatch.fact_id] = askNum;

    if (
      topMatch.disclosure_mode === "requires_probe" &&
      askNum === 1 &&
      topMatch.vague_decoy
    ) {
      this.state.disclosed_decoy_fact_ids.add(topMatch.fact_id);
      unlockedStatements.push(topMatch.vague_decoy);
    } else {
      this.state.disclosed_exact_fact_ids.add(topMatch.fact_id);
      unlockedStatements.push(topMatch.exact_truth);
    }

    // Inject scheduled self-revision negative control if trigger turn reached
    for (const fact of persona.known_facts) {
      if (
        fact.revises_fact_id &&
        !this.state.triggered_revisions.has(fact.fact_id) &&
        this.state.disclosed_exact_fact_ids.has(fact.revises_fact_id) &&
        fact.revision_trigger_turn !== null &&
        this.state.turn_count >= fact.revision_trigger_turn
      ) {
        this.state.triggered_revisions.add(fact.fact_id);
        this.state.disclosed_exact_fact_ids.add(fact.fact_id);
        unlockedStatements.push(`Actually, let me revise my earlier point: ${fact.exact_truth}`);
      }
    }

    // Inject fatigue cues past onset turn
    if (this.state.turn_count >= persona.behavior.fatigue_onset_turn + 2) {
      unlockedStatements.push("I'm very busy and need to wrap up soon.");
    } else if (this.state.turn_count >= persona.behavior.fatigue_onset_turn) {
      unlockedStatements.push("Let's keep this brief—I have a hard stop shortly.");
    }

    return unlockedStatements.join(" ");
  }
}
