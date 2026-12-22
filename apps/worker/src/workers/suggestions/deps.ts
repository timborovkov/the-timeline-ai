import type { Db } from '@timeline/db';
import { evidencePacks, getEnv, integrations, llm, queue, type withTeam } from '@timeline/shared';
import * as taskCategories from '@timeline/shared/task-categories';

type StructuredChat = typeof llm.chatStructured;

/** Model calls the suggestion stages make. */
export interface SuggestionModels {
  /** Drafts proposals, resolves identities and names repair people. */
  chat: StructuredChat;
  /** Checks communication drafts for completeness. */
  audit: StructuredChat;
  /** Confirms the passage behind a repair relationship. */
  reviewEvidence: StructuredChat;
  /** Task category enrichment; null leaves new tasks unclassified. */
  classifyTasks: typeof taskCategories.classifyTaskCategories | null;
  /** One model for every path instead of each path's configured role. */
  modelId: string | undefined;
  /** A model can answer: one is injected or a provider key is configured. */
  available: () => boolean;
}

interface SuggestionQueue {
  enqueue: typeof queue.enqueueSuggestionJob;
  takeIngestSlot: typeof integrations.takeConnectionIngestSlot;
}

export interface SuggestionEvidenceSources {
  buildPack: typeof evidencePacks.buildEvidencePack;
  /** Source passages that mention the objects an identity repair reviews. */
  identityEvidence: (
    scope: ReturnType<typeof withTeam>,
    objectIds: string[],
  ) => Promise<{ objectId: string; rawEventId: string; text: string }[]>;
}

export interface SuggestionDeps {
  db: Db;
  getEnv: typeof getEnv;
  models: SuggestionModels;
  queue: SuggestionQueue;
  evidence: SuggestionEvidenceSources;
}

/** State one job carries through its stages; none of it is a dependency. */
export interface SuggestionJobState {
  /** The maintenance run whose lease guards this job's proposal writes. */
  maintenanceLease?: { id: string; token: string };
  /** Collects pending item ids for record maintenance after the job. */
  recordMaintenanceCandidates?: Set<string>;
  /** Lets the daily cleanup tick fan out one job per workspace. */
  dispatchGlobalCleanup?: boolean;
}

export interface SuggestionDepOverrides {
  getEnv?: typeof getEnv;
  models?: Partial<Omit<SuggestionModels, 'available'>>;
  queue?: Partial<SuggestionQueue>;
  evidence?: Partial<SuggestionEvidenceSources>;
}

export function suggestionDeps(db: Db, overrides: SuggestionDepOverrides = {}): SuggestionDeps {
  const env = overrides.getEnv ?? getEnv;
  const { chat: injectedChat, ...models } = overrides.models ?? {};
  const chat = injectedChat ?? llm.chatStructured;
  return {
    db,
    getEnv: env,
    models: {
      chat,
      audit: models.audit ?? chat,
      reviewEvidence: models.reviewEvidence ?? chat,
      // An injected model never falls through to the live task classifier.
      classifyTasks:
        models.classifyTasks === undefined
          ? injectedChat
            ? null
            : taskCategories.classifyTaskCategories
          : models.classifyTasks,
      modelId: models.modelId,
      available: () => Boolean(injectedChat) || Boolean(env().OPENROUTER_API_KEY),
    },
    queue: {
      enqueue: overrides.queue?.enqueue ?? queue.enqueueSuggestionJob,
      takeIngestSlot: overrides.queue?.takeIngestSlot ?? integrations.takeConnectionIngestSlot,
    },
    evidence: {
      buildPack: overrides.evidence?.buildPack ?? evidencePacks.buildEvidencePack,
      identityEvidence:
        overrides.evidence?.identityEvidence ??
        ((scope, objectIds) => scope.engineMaintenance.identityEvidence(objectIds, true)),
    },
  };
}
