import { requireValue } from '@timeline/shared/evals/benchmark';
import { attachUniqueHubsToBundles, qualifyWorkspaceHubs } from '@timeline/shared/suggestions';
import { expect, test } from 'bun:test';
import type { z } from 'zod';

import {
  communicationDraftAccountingErrors,
  communicationGroundingDegradations,
  markUnverifiedGrounding,
} from '#src/workers/communication-audit.js';
import { suggestionExtractionSchema } from '#src/workers/suggestions/schemas.js';
import { auditCommunicationDrafts } from '#src/workers/suggestions/stages/audit.js';
const event = '11111111-1111-4111-8111-111111111111';
const bundles = [{ items: [{ auditId: 'task', proposedPayload: {} }] }];
test('checked field or item removal is reported for review', () => {
  const original = [
    { items: [{ auditId: 'task', proposedPayload: { status: 'done', assigneeUserId: null } }] },
  ];
  expect(communicationGroundingDegradations(original, original)).toEqual([]);
  expect(communicationGroundingDegradations(original, bundles)).not.toEqual([]);
  expect(communicationGroundingDegradations(original, [])).not.toEqual([]);
});

test('draft accounting requires explicit retention or rejection without conflating work', () => {
  const item = {
    operation: 'create',
    targetKind: 'task',
    proposedPayload: { canonicalName: 'Prepare deployment checklist' },
  };
  const draft = { id: 'draft-0-0', item };
  const retained = { ...item, sourceDraftId: draft.id };
  const check = (
    items: (typeof item & { sourceDraftId?: string | null })[],
    removedDrafts: { id: string }[] = [],
    drafts = [draft],
  ) => communicationDraftAccountingErrors({ drafts, bundles: [{ items }], removedDrafts });
  expect(check([retained])).toEqual([]);
  expect(check([], [{ id: draft.id }])).toEqual([]);
  expect(check([retained, { ...item, sourceDraftId: null }])).toEqual([]);
  expect(
    check(
      [
        {
          ...item,
          targetKind: 'object',
          proposedPayload: { canonicalName: 'Customer' },
          sourceDraftId: null,
        },
      ],
      [{ id: draft.id }],
    ),
  ).toEqual([]);
  expect(check([]).length).toBeGreaterThan(0);
  expect(check([retained, retained]).length).toBeGreaterThan(0);
  expect(check([retained], [{ id: draft.id }]).length).toBeGreaterThan(0);
  expect(check([{ ...retained, sourceDraftId: 'invented' }]).length).toBeGreaterThan(0);
  expect(check([{ ...retained, targetKind: 'object' }]).length).toBeGreaterThan(0);
  expect(check([retained], [], [draft, { id: 'draft-0-1', item }]).length).toBeGreaterThan(0);
});

test('generated vendor relationships preserve the audited task identity', () => {
  const before = [
    {
      items: [
        {
          auditId: 'checked-task',
          operation: 'create',
          targetKind: 'task',
          title: 'Review print proofs',
          proposedPayload: { assigneeUserId: event, dueAt: '2026-06-12T09:00:00Z', status: 'todo' },
        },
      ],
    },
  ];
  const after = attachUniqueHubsToBundles({
    bundles: before,
    qualified: qualifyWorkspaceHubs({
      hubs: [{ id: 'vendor', name: 'Printworks', type: 'vendor', aliases: [], status: 'active' }],
      text: 'Review print proofs for Printworks.',
    }),
  });
  expect(after[0]?.items).toHaveLength(2);
  expect(after[0]?.items[0]?.auditId).toBe('checked-task');
  expect(after[0]?.items[1]?.auditId).toBeUndefined();
  expect(communicationGroundingDegradations(before, after)).toEqual([]);
});

test('create-to-update resolution drops only an unsupported new-task default', () => {
  const before = [
    {
      items: [
        {
          auditId: 'task',
          operation: 'create',
          targetKind: 'task',
          proposedPayload: { status: 'todo', parentObjectId: 'project' },
          grounding: [],
        },
      ],
    },
  ];
  const after = [
    {
      items: [
        { auditId: 'task', operation: 'update', proposedPayload: { parentObjectId: 'project' } },
      ],
    },
  ];
  expect(communicationGroundingDegradations(before, after)).toEqual([]);
  expect(
    communicationGroundingDegradations(
      [
        {
          items: [
            {
              ...requireValue(requireValue(before[0]).items[0]),
              grounding: [{ field: 'status' }],
            },
          ],
        },
      ],
      after,
    ).flatMap((entry) => entry.fields),
  ).toContain('status');
  expect(
    communicationGroundingDegradations(before, [
      {
        items: [
          { auditId: 'task', operation: 'create', proposedPayload: { parentObjectId: 'project' } },
        ],
      },
    ]).flatMap((entry) => entry.fields),
  ).toContain('status');
  expect(
    communicationGroundingDegradations(before, [
      { items: [{ auditId: 'task', operation: 'update', proposedPayload: {} }] },
    ]).flatMap((entry) => entry.fields),
  ).toContain('parentObjectId');
});

test('an audited named project attachment is reported when it disappears or changes identity', () => {
  const before = [
    {
      items: [
        {
          auditId: 'task',
          operation: 'create',
          proposedPayload: { createProjectName: 'Compliance rollout' },
        },
      ],
    },
  ];
  const projects = [{ id: 'project', name: 'Compliance program', aliases: ['Compliance rollout'] }];
  const resultingTask = (proposedPayload: Record<string, unknown>) => [
    { items: [{ auditId: 'task', operation: 'create', proposedPayload }] },
  ];
  expect(
    communicationGroundingDegradations(before, resultingTask({})).flatMap((entry) => entry.fields),
  ).toContain('createProjectName');
  expect(
    communicationGroundingDegradations(
      before,
      resultingTask({ parentObjectId: 'wrong-project', projectName: 'Compliance rollout' }),
      projects,
    ).flatMap((entry) => entry.fields),
  ).toContain('createProjectName');
  expect(
    communicationGroundingDegradations(
      before,
      resultingTask({ parentObjectId: 'project', projectName: 'Compliance program' }),
      projects,
    ),
  ).toEqual([]);
});

test('an unverified claim downgrades only its own bundle and keeps sibling proposals', () => {
  const before = [
    {
      items: [
        {
          auditId: 'login',
          title: 'Fix login',
          operation: 'create',
          targetKind: 'task',
          proposedPayload: { canonicalName: 'Fix login', assigneeUserId: event, dueAt: 'x' },
        },
        {
          auditId: 'acme',
          title: 'Acme',
          operation: 'create',
          targetKind: 'object',
          proposedPayload: { type: 'company', canonicalName: 'Acme' },
        },
      ],
    },
    {
      items: [
        {
          auditId: 'docs',
          title: 'Update docs',
          operation: 'create',
          targetKind: 'task',
          proposedPayload: { canonicalName: 'Update docs' },
        },
      ],
    },
  ];
  const after = [
    {
      title: 'Login',
      confidence: 'high' as 'low' | 'medium' | 'high',
      reason: 'Reported in chat.',
      items: [
        {
          auditId: 'login',
          operation: 'create',
          targetKind: 'task',
          proposedPayload: { canonicalName: 'Fix login' },
        },
      ],
    },
    {
      title: 'Docs',
      confidence: 'high' as 'low' | 'medium' | 'high',
      items: [
        {
          auditId: 'docs',
          operation: 'create',
          targetKind: 'task',
          proposedPayload: { canonicalName: 'Update docs' },
        },
      ],
    },
  ];
  const degradations = communicationGroundingDegradations(before, after);
  expect(degradations).toEqual([
    { auditId: 'login', title: 'Fix login', omitted: false, fields: ['assigneeUserId', 'dueAt'] },
    { auditId: 'acme', title: 'Acme', omitted: true, fields: [] },
  ]);
  const marked = markUnverifiedGrounding(before, after, degradations);
  expect(marked.bundles).toHaveLength(2);
  expect(marked.bundles[0]?.confidence).toBe('low');
  expect(marked.bundles[0]?.items).toEqual(after[0]?.items);
  expect(marked.bundles[0]?.reason).toContain('assignee and deadline for “Fix login”');
  expect(marked.bundles[0]?.reason).toContain('“Acme” could not be verified');
  expect(marked.unverified[0]).toHaveLength(2);
  expect(marked.bundles[1]).toEqual(after[1]);
  expect(marked.unverified[1]).toEqual([]);
});

test('a retained update that loses its rename or stage is marked, and the note survives a long reason', () => {
  const update = (proposedPayload: Record<string, unknown>) => ({
    auditId: 'deal',
    title: 'Acme renewal',
    operation: 'update',
    targetKind: 'object',
    proposedPayload,
  });
  const before = [
    { items: [update({ canonicalName: 'Acme renewal 2027', stage: 'proposal', dueAt: 'x' })] },
  ];
  const after = [
    {
      title: 'Acme renewal',
      confidence: 'high' as 'low' | 'medium' | 'high',
      reason: 'r'.repeat(1_000),
      items: [update({ dueAt: 'x' })],
    },
  ];
  const degradations = communicationGroundingDegradations(before, after);
  expect(degradations).toEqual([
    { auditId: 'deal', title: 'Acme renewal', omitted: false, fields: ['stage', 'canonicalName'] },
  ]);
  const [bundle] = markUnverifiedGrounding(before, after, degradations).bundles;
  expect(bundle?.confidence).toBe('low');
  expect(bundle?.reason).toContain('stage and name for “Acme renewal”');
  expect(bundle?.reason.length).toBeLessThanOrEqual(1_000);
});

test('the check can cite only rows the evidence pack holds', async () => {
  const packed = '11111111-1111-4111-8111-111111111111';
  const omitted = '22222222-2222-4222-8222-222222222222';
  const at = new Date('2026-06-02T09:00:00Z');
  let accepts: ((rawEventId: string) => boolean) | undefined;
  await auditCommunicationDrafts(
    ((request: { schema: z.ZodType }) => {
      const answer = (rawEventId: string) => ({
        bundles: [],
        coverage: [
          {
            kind: 'other',
            disposition: 'no_action',
            existingIds: [],
            reason: 'Nothing to do.',
            evidence: [{ rawEventId, quote: 'Thread message' }],
          },
        ],
        pendingAmendments: [],
      });
      accepts = (id) => request.schema.safeParse(answer(id)).success;
      return Promise.resolve({ object: answer(packed) });
    }) as unknown as Parameters<typeof auditCommunicationDrafts>[0],
    {
      row: { id: packed, occurredAt: at },
      text: 'Thread message one.',
      profile: { humanCommunication: true },
      modelId: 'test',
      prompt: `row_id=${packed} Thread message one. row_id=${omitted} Thread message two.`,
      drafts: [],
      amendmentCandidates: [],
      objects: { matchingEntityRows: [] },
      pack: { packSources: [{ rawEventId: packed, contentText: 'Thread message one.' }] },
      planning: { hubRows: [], pendingTaskRows: [], pendingCalendarRows: [], calendarRows: [] },
    } as unknown as Parameters<typeof auditCommunicationDrafts>[1],
  );
  expect(accepts?.(packed)).toBe(true);
  expect(accepts?.(omitted)).toBe(false);
});

test('an unaudited draft can cite only the pack rows it was given', () => {
  const schema = suggestionExtractionSchema([event]);
  const draft = (rawEventId: string) => ({
    bundles: [
      {
        title: 'Renewal',
        confidence: 'high',
        items: [
          {
            operation: 'create',
            targetKind: 'task',
            title: 'Send the quote',
            proposedPayload: { canonicalName: 'Send the quote' },
            evidenceRawEventIds: [rawEventId],
          },
        ],
      },
    ],
  });
  expect(schema.safeParse(draft(event)).success).toBe(true);
  expect(schema.safeParse(draft('22222222-2222-4222-8222-222222222222')).success).toBe(false);
});
