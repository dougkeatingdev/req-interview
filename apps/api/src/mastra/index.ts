import { Mastra } from "@mastra/core";
import type { StateRepository } from "../db/repository.ts";
import {
  briefSynthesizerAgent,
  corpusAnalystAgent,
  extractorVerifierAgent,
  gapStrategistAgent,
  interviewerAgent,
  synthesizerAgent,
  turnClassifierAgent,
} from "./agents.ts";
import { createAdaptiveInterviewWorkflow } from "./workflows/adaptive-interview.ts";
import { createAdjudicationWorkflow } from "./workflows/adjudication.ts";
import { drainOutbox } from "./workflows/async-pipeline.ts";
import { createStage0Workflow } from "./workflows/stage0-ingestion.ts";
import { createSynthesisWorkflow } from "./workflows/synthesis.ts";

export function createMastraOrchestrator(repo: StateRepository) {
  const onOutboxReady = async (projectId: string) => {
    await drainOutbox(repo, projectId);
  };

  return new Mastra({
    agents: {
      corpusAnalystAgent,
      gapStrategistAgent,
      turnClassifierAgent,
      interviewerAgent,
      extractorVerifierAgent,
      synthesizerAgent,
      briefSynthesizerAgent,
    },
    workflows: {
      stage0IngestionWorkflow: createStage0Workflow(repo),
      adaptiveInterviewWorkflow: createAdaptiveInterviewWorkflow(repo, onOutboxReady),
      synthesisWorkflow: createSynthesisWorkflow(repo),
      adjudicationWorkflow: createAdjudicationWorkflow(repo),
    },
  });
}
