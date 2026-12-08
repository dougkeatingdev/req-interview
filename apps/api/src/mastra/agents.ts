import { openai } from "@ai-sdk/openai";
import { Agent, createMockModel } from "@mastra/core";

export function isLiveLlmEnabled(): boolean {
  const mode = (process.env.LLM_MODE ?? "auto").toLowerCase();
  if (mode === "mock") return false;
  return Boolean(process.env.OPENAI_API_KEY);
}

function getFastModel() {
  if (!isLiveLlmEnabled()) {
    return createMockModel({ mockText: "{}" });
  }
  const modelName = (process.env.MODEL_FAST ?? "gpt-4o-mini").replace(/^openai\//, "");
  return openai(modelName);
}

function getMidModel() {
  if (!isLiveLlmEnabled()) {
    return createMockModel({ mockText: "{}" });
  }
  const modelName = (process.env.MODEL_MID ?? "gpt-4o").replace(/^openai\//, "");
  return openai(modelName);
}

export const corpusAnalystAgent = new Agent({
  name: "Corpus Analyst",
  instructions:
    "You are the Corpus Analyst agent. You parse product briefs into structured Scope Charters, " +
    "evaluate background document spans for relevance (authoritative, legacy_reference, tangential, out_of_scope), " +
    "and extract atomic domain assertions as unverified assumptions with verbatim quotes.",
  model: getFastModel(),
});

export const gapStrategistAgent = new Agent({
  name: "Gap Strategist",
  instructions:
    "You are the Gap Strategist agent. You draft concise confirmation prompts for legacy assumptions, " +
    "discrepancy resolution prompts for conflicting docs, open domain questions for missing coverage slots, " +
    "and triage emergent leads against the Scope Charter.",
  model: getMidModel(),
});

export const turnClassifierAgent = new Agent({
  name: "Turn Classifier",
  instructions:
    "You are the fast Turn Classifier agent. Given an active KnowledgeGap, preceding agent question, " +
    "stakeholder reply, upcoming open gaps, and existing claims, classify the stakeholder's turn into " +
    "one of: resolved, ambiguous_or_partial, emergent_scope, wrong_sme, contradiction_detected, " +
    "off_topic_or_meta, end_requested. Mark ambiguous_or_partial when NFRs lack numeric bounds.",
  model: getFastModel(),
});

export const interviewerAgent = new Agent({
  name: "Interviewer",
  instructions:
    "You are a senior Business Analyst and Solutions Architect conducting a focused stakeholder interview. " +
    "Ask exactly ONE concise, natural question per turn tailored to the stakeholder's role and turn strategy. " +
    "Never interrogate tired stakeholders or drift off-agenda.",
  model: getMidModel(),
});

export const extractorVerifierAgent = new Agent({
  name: "Extractor & Verifier",
  instructions:
    "You are the Extractor & Verifier agent. Extract atomic, verifiable software requirement claims " +
    "with exact verbatim quotes copied character-for-character from stakeholder utterances, and adjudicate " +
    "semantic relationships (corroborates, refines, supersedes, contradicts, unrelated) between claim pairs.",
  model: getMidModel(),
});

export const synthesizerAgent = new Agent({
  name: "EARS Synthesizer",
  instructions:
    "You are the EARS Requirements Synthesizer. Compile verified domain claim clusters into atomic " +
    "ISO/IEC/IEEE 29148 EARS requirements with testable Gherkin Acceptance Criteria. " +
    "Cite ONLY provided claim_ids. Never invent numeric thresholds, SLAs, or protocols absent from claims.",
  model: getMidModel(),
});

export const briefSynthesizerAgent = new Agent({
  name: "Decision Brief Synthesizer",
  instructions:
    "You are the Decision Brief Synthesizer. Present competing stakeholder positions neutrally and symmetrically " +
    "with pros, cons, architectural implications, and an optional middle-ground compromise proposal. " +
    "Never nudge the project lead toward a specific position.",
  model: getMidModel(),
});
