import type { ExtractionRun, ExtractionSource } from '#src/workers/suggestions/sources/types.js';

/**
 * Historical repair of one existing object from an event that names it. Only
 * evidence-supported updates to that object survive, and fields a person edited
 * are left alone. The cleanup run owns completion, so the event stays eligible
 * for ordinary extraction.
 */
export function objectRepairSource(run: ExtractionRun, objectId: string): ExtractionSource {
  return {
    ...run,
    conversation: null,
    singleEvent: false,
    focusObjectId: objectId,
    alreadyExtracted: () => false,
    explicitMerge: null,
    pendingAmendments: false,
    packInput: () => ({ objectId }),
    anchorPackId: run.anchor.id,
    draftInstructions: ` This is historical repair for existing object ${objectId}. Propose only evidence-supported updates to that listed object; do not create objects or infer changes from its age.`,
    selectDrafts: async (scope, bundles) => {
      const modelBundles = bundles.map((bundle) => ({
        ...bundle,
        items: bundle.items.filter(
          (item) => item.operation === 'update' && item.targetId === objectId,
        ),
      }));
      const humanFields = await scope.engineMaintenance.humanEditedFields(objectId);
      for (const bundle of modelBundles)
        for (const item of bundle.items) {
          item.proposedPayload = Object.fromEntries(
            Object.entries(item.proposedPayload).filter(([key]) => {
              const canonicalField =
                (
                  {
                    ownerName: 'ownerUserId',
                    assigneeName: 'assigneeUserId',
                    parentObjectId: 'primaryProjectId',
                    projectName: 'primaryProjectId',
                    createProjectName: 'primaryProjectId',
                  } as Record<string, string>
                )[key] ?? key;
              return !humanFields.some(({ field }) => field === canonicalField);
            }),
          );
        }
      return modelBundles;
    },
    preservePersonEmails: false,
    dedupe: {
      documentChunkId: null,
      rawEventId: run.anchor.id,
      conversationKey: null,
      includeItems: true,
    },
    proposalMetadata: {},
  };
}
