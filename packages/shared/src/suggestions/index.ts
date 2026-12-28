export * from '#src/suggestions/identity-resolution.js';
import { chatStructured as defaultChatStructured } from '#src/llm/chat.js';
import {
  acceptAll,
  acceptObjectMergeSuggestionItem,
  acceptSelected,
  acceptSuggestionItem,
  acceptSuggestionItemWithOutcome,
} from '#src/suggestions/acceptance.js';
import { withCalendarResolutionHints } from '#src/suggestions/calendar-resolution.js';
import {
  reconcileCanonicalChange,
  reconcileObjectMerge,
} from '#src/suggestions/canonical-changes.js';
import type { SuggestionContext, SuggestionScopeDeps } from '#src/suggestions/context.js';
import { createOrMergeSuggestionBundle } from '#src/suggestions/create.js';
import { reconcileDuplicatePendingApprovals } from '#src/suggestions/dedupe.js';
import {
  canonicalProposalPayloadIssues,
  normalizeProposalPayload,
} from '#src/suggestions/kinds/index.js';
import { repairApprovalProjectionForOutput } from '#src/suggestions/projection-repair.js';
import {
  getApprovalItemCounts,
  inspectSuggestionEvidence,
  listPendingSuggestions,
  listPendingSuggestionsForObject,
  listSuggestions,
  loadBundle,
} from '#src/suggestions/read.js';
import {
  applyPendingRecordMaintenance,
  getRecordMaintenancePolicy,
  setRecordMaintenancePolicy,
  undoAutomaticTaskUpdate,
} from '#src/suggestions/record-maintenance.js';
import { rejectSuggestionItem } from '#src/suggestions/reject.js';
import { uniqueActiveObjectByName } from '#src/suggestions/relationship-endpoints.js';
import { recoverInterruptedTaskCreateAcceptances } from '#src/suggestions/resolution.js';
import {
  confirmExistingTaskUpdate,
  reviseSuggestionItem,
  reviseTaskSuggestionItem,
  setProposalMember,
} from '#src/suggestions/revise.js';
import { reconcileStaleSuggestionItem } from '#src/suggestions/stale.js';
import { acceptedConversationTaskEvidence } from '#src/suggestions/task-evidence.js';

export { listTeamsWithInterruptedTaskCreateAcceptances } from '#src/suggestions/resolution.js';
export { suggestionDedupeKey } from '#src/suggestions/dedupe-key.js';
export {
  attachUniqueHubsToBundles,
  chronologicalLifecycleEvidence,
  explicitArchiveInstruction,
  explicitArchiveRetraction,
  explicitLifecycleState,
  hubEvidenceText,
  hubsChanged,
  qualifyWorkspaceContainerHubs,
  qualifyWorkspaceHubs,
  recallRelatedDecisions,
  sharesDistinctiveWords,
  recallRelatedOpenWork,
  selectPromptObjects,
  stripAmbiguousLifecycleUpdates,
  WORKSPACE_HUB_TYPES,
  type QualifiedWorkspaceHubs,
  type WorkspaceHub,
} from '#src/suggestions/hub-context.js';
export {
  mergeInheritedLinkedHubs,
  loadLinkedWorkspaceHubsForRawEvent,
} from '#src/suggestions/linked-hubs.js';
export { canonicalProposalPayloadIssues, normalizeProposalPayload };
export type { SuggestionScopeDeps } from '#src/suggestions/context.js';
export {
  type SuggestionItemInput,
  type SuggestionEvidenceInput,
  type CreateSuggestionInput,
  type SuggestionListStatus,
  type ApprovalItemCounts,
  type SuggestionBundle,
  type SuggestionItem,
  type SuggestionEvidenceChange,
  type RevisedSuggestionItem,
  type CalendarResolutionEventSummary,
  type CalendarResolutionHint,
  type SuggestionEvidence,
  type DuplicatePendingApprovalPair,
  type DuplicatePendingApprovalReconcileResult,
} from '#src/suggestions/types.js';
export {
  stampUniqueWorkItemAliasesOntoBundles,
  uniqueWorkItemAliasesFromText,
} from '#src/suggestions/work-item-aliases.js';

export function createSuggestionScope(deps: SuggestionScopeDeps) {
  const ctx: SuggestionContext = {
    ...deps,
    chatStructured: deps.chatStructured ?? defaultChatStructured,
    teamMemberDirectoryPromise: null,
    boardLaneLabelsByBoardId: new Map(),
    acceptSiblingItem: (itemId) => acceptSuggestionItem(ctx, itemId),
  };
  return {
    createOrMergeSuggestionBundle: createOrMergeSuggestionBundle.bind(null, ctx),
    listSuggestions: listSuggestions.bind(null, ctx),
    listPendingSuggestions: listPendingSuggestions.bind(null, ctx),
    listPendingSuggestionsForObject: listPendingSuggestionsForObject.bind(null, ctx),
    withCalendarResolutionHints: withCalendarResolutionHints.bind(null, ctx),
    getSuggestion: loadBundle.bind(null, ctx),
    repairApprovalProjectionForOutput: repairApprovalProjectionForOutput.bind(null, ctx),
    getApprovalItemCounts: getApprovalItemCounts.bind(null, ctx),
    acceptSuggestionItem: acceptSuggestionItem.bind(null, ctx),
    acceptSuggestionItemWithOutcome: acceptSuggestionItemWithOutcome.bind(null, ctx),
    getRecordMaintenancePolicy: getRecordMaintenancePolicy.bind(null, ctx),
    acceptedConversationTaskEvidence: acceptedConversationTaskEvidence.bind(null, ctx),
    setRecordMaintenancePolicy: setRecordMaintenancePolicy.bind(null, ctx),
    applyPendingRecordMaintenance: applyPendingRecordMaintenance.bind(null, ctx),
    uniqueActiveObjectByName: uniqueActiveObjectByName.bind(null, ctx),
    undoAutomaticTaskUpdate: undoAutomaticTaskUpdate.bind(null, ctx),
    acceptObjectMergeSuggestionItem: acceptObjectMergeSuggestionItem.bind(null, ctx),
    reconcileCanonicalChange: reconcileCanonicalChange.bind(null, ctx),
    reconcileObjectMerge: reconcileObjectMerge.bind(null, ctx),
    reconcileStaleSuggestionItem: reconcileStaleSuggestionItem.bind(null, ctx),
    reconcileDuplicatePendingApprovals: reconcileDuplicatePendingApprovals.bind(null, ctx),
    inspectSuggestionEvidence: inspectSuggestionEvidence.bind(null, ctx),
    rejectSuggestionItem: rejectSuggestionItem.bind(null, ctx),
    recoverInterruptedTaskCreateAcceptances: recoverInterruptedTaskCreateAcceptances.bind(
      null,
      ctx,
    ),
    acceptAll: acceptAll.bind(null, ctx),
    acceptSelected: acceptSelected.bind(null, ctx),
    reviseSuggestionItem: reviseSuggestionItem.bind(null, ctx),
    reviseTaskSuggestionItem: reviseTaskSuggestionItem.bind(null, ctx),
    setProposalMember: setProposalMember.bind(null, ctx),
    confirmExistingTaskUpdate: confirmExistingTaskUpdate.bind(null, ctx),
  };
}

export type SuggestionScope = ReturnType<typeof createSuggestionScope>;
export { resolveSemanticIdentity } from '#src/suggestions/semantic-identity.js';
export { assertDevelopmentResetEnvironment } from '#src/suggestions/development-reset.js';
