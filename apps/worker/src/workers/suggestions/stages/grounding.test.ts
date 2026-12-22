import { expect, test } from 'bun:test';

import type { CleanupObjectRow, RawEventRow } from '#src/workers/suggestions/common.js';
import type {
  SuggestionBundleOutput,
  SuggestionItemOutput,
} from '#src/workers/suggestions/schemas.js';
import type { SourceEvidencePack } from '#src/workers/suggestions/stages/evidence-pack.js';
import {
  prepareProposalGrounding,
  quoteOccursIn,
} from '#src/workers/suggestions/stages/grounding.js';

const ANCHOR = '11111111-1111-4111-8111-111111111111';
const EARLIER = '22222222-2222-4222-8222-222222222222';
const ACME = '33333333-3333-4333-8333-333333333333';
const TASK = '44444444-4444-4444-8444-444444444444';
const ALICE = '55555555-5555-4555-8555-555555555555';
const BOB = '66666666-6666-4666-8666-666666666666';
const MEMBERS = [
  { userId: ALICE, name: 'Alice Smith' },
  { userId: BOB, name: 'Bob Jones' },
];
const ANCHOR_AT = new Date('2026-06-02T09:00:00Z');
const EARLIER_AT = new Date('2026-06-01T09:00:00Z');
const ANCHOR_TEXT = 'Bob will send the Acme renewal quote by Friday. Acme is our customer.';
const EARLIER_TEXT = 'Could someone maybe look at the onboarding deck at some point?';

function grounding(
  objects: CleanupObjectRow[] = [],
  members: { userId: string; name: string | null }[] = [],
) {
  const ground = prepareProposalGrounding({
    row: { id: ANCHOR, occurredAt: ANCHOR_AT } as RawEventRow,
    text: ANCHOR_TEXT,
    conversation: null,
    pack: {
      packSources: [{ rawEventId: EARLIER, contentText: EARLIER_TEXT, occurredAt: EARLIER_AT }],
    } as unknown as SourceEvidencePack,
    hubs: [{ id: ACME, type: 'company', name: 'Acme' }],
    members,
  });
  return (bundles: SuggestionBundleOutput[]) => ground.ground(objects, bundles);
}

function task(overrides: Partial<SuggestionItemOutput> = {}): SuggestionItemOutput {
  return {
    auditId: 'checked-0-0',
    operation: 'create',
    targetKind: 'task',
    title: 'Send the Acme renewal quote',
    verdict: 'supported',
    proposedPayload: { canonicalName: 'Send the Acme renewal quote', status: 'todo' },
    grounding: [],
    ...overrides,
  };
}
const bundle = (...items: SuggestionItemOutput[]): SuggestionBundleOutput => ({
  title: 'Renewal quote',
  confidence: 'high',
  items,
});

test('a quote matches its row after normalizing width, quotes, dashes, spacing and case', () => {
  const text = 'Ｗe’ll ship the “beta” build — Friday.\n\nThanks';
  expect(quoteOccursIn(text, 'we\'ll ship the "BETA" build - friday.')).toBe(true);
  expect(quoteOccursIn('Lähetän tarjouksen huomenna.', 'lähetän tarjouksen')).toBe(true);
  expect(quoteOccursIn(text, 'we will ship the beta build')).toBe(false);
  expect(quoteOccursIn(text, '')).toBe(false);
});

test('a short quote grounds only a row it fully covers', () => {
  expect(quoteOccursIn('ok', 'OK')).toBe(true);
  expect(quoteOccursIn('ok, I will look at it later', 'ok')).toBe(false);
});

test('a short quote in a script without word spacing still grounds', () => {
  const text = '小李负责登录页面，周五前交。';
  expect(quoteOccursIn(text, '周五前交')).toBe(true);
  expect(quoteOccursIn(text, '登录')).toBe(false);
});

test('a cancellation needs a verified status claim and keeps the record as cancelled', () => {
  const existing = { id: TASK, type: 'task', canonicalName: 'Renewal quote' } as CleanupObjectRow;
  const cancel = (verdict: 'supported' | 'tentative') =>
    grounding([existing])([
      bundle(
        task({
          operation: 'archive_or_cancel',
          targetId: TASK,
          proposedPayload: {},
          grounding: [
            {
              field: 'status',
              rawEventId: ANCHOR,
              quote: 'Bob will send the Acme renewal quote',
              verdict,
            },
          ],
        }),
      ),
    ]).bundles[0]?.items;
  expect(cancel('tentative')).toEqual([]);
  expect(cancel('supported')).toMatchObject([
    { operation: 'update', proposedPayload: { status: 'cancelled' } },
  ]);
});

test('a claim naming one member does not ground an assignment to another', () => {
  const { bundles, claims } = grounding(
    [],
    MEMBERS,
  )([
    bundle(
      task({
        proposedPayload: { canonicalName: 'Send the Acme renewal quote', assigneeUserId: ALICE },
        grounding: [
          {
            field: 'assignee',
            rawEventId: ANCHOR,
            quote: 'Bob will send the Acme renewal quote',
            value: BOB,
            verdict: 'supported',
          },
        ],
      }),
    ),
  ]);
  expect(bundles[0]?.items[0]?.proposedPayload).toEqual({
    canonicalName: 'Send the Acme renewal quote',
  });
  expect(claims.taskClaims.size).toBe(0);
});

test('one person’s claim covers only the role that names them', () => {
  const claim = {
    field: 'assignee' as const,
    rawEventId: ANCHOR,
    quote: 'Bob will send the Acme renewal quote',
    value: BOB,
    verdict: 'supported' as const,
  };
  const kept = (payload: Record<string, unknown>, update = false) =>
    grounding(
      [{ id: TASK, type: 'task', canonicalName: 'Quote' } as CleanupObjectRow],
      MEMBERS,
    )([
      bundle(
        task({
          ...(update ? { operation: 'update' as const, targetId: TASK } : {}),
          proposedPayload: payload,
          grounding: [claim],
        }),
      ),
    ]).bundles[0]?.items[0]?.proposedPayload;
  expect(kept({ canonicalName: 'Quote', assigneeUserId: BOB, ownerUserId: ALICE })).toEqual({
    canonicalName: 'Quote',
    assigneeUserId: BOB,
  });
  expect(kept({ canonicalName: 'Quote', assigneeName: 'Alice', ownerName: 'Bob' })).toEqual({
    canonicalName: 'Quote',
    ownerName: 'Bob',
  });
  // A withdrawal naming only Bob clears one stated role, never both at once.
  expect(kept({ ownerUserId: null }, true)).toEqual({ ownerUserId: null });
  expect(kept({ assigneeUserId: null, ownerUserId: null }, true)).toBeUndefined();
});

test('a link needs a claim naming one of its ends', () => {
  const link = (toEntityId: string, toName: string) =>
    grounding([
      { id: TASK, type: 'task', canonicalName: 'Renewal quote' },
      { id: toEntityId, type: 'company', canonicalName: toName },
    ] as CleanupObjectRow[])([
      bundle(
        task({
          targetKind: 'object_relationship',
          proposedPayload: { kind: 'related', fromEntityId: TASK, toEntityId },
          grounding: [
            {
              field: 'customer',
              rawEventId: ANCHOR,
              quote: 'Acme is our customer.',
              value: ACME,
              verdict: 'supported',
            },
          ],
        }),
      ),
    ]).bundles[0]?.items.length;
  expect(link(ACME, 'Acme')).toBe(1);
  expect(link('77777777-7777-4777-8777-777777777777', 'Globex')).toBe(0);
});

test('a change the check judged unsupported, tentative or wrong-actor is not proposed', () => {
  for (const verdict of ['unsupported', 'tentative', 'wrong_actor'] as const) {
    const { bundles } = grounding()([bundle(task({ verdict }))]);
    expect(bundles[0]?.items).toEqual([]);
  }
  // A change the check never judged is never proposed either.
  const { bundles } = grounding()([bundle(task({ verdict: undefined }))]);
  expect(bundles[0]?.items).toEqual([]);
});

test('an assignment the check attributes to another actor is removed and the task kept', () => {
  const { bundles, claims } = grounding()([
    bundle(
      task({
        proposedPayload: {
          canonicalName: 'Send the Acme renewal quote',
          assigneeName: 'Alice',
          dueAt: '2026-06-05T00:00:00.000Z',
        },
        grounding: [
          {
            field: 'assignee',
            rawEventId: ANCHOR,
            quote: 'Bob will send the Acme renewal quote',
            verdict: 'wrong_actor',
          },
          {
            field: 'dueAt',
            rawEventId: ANCHOR,
            quote: 'send the Acme renewal quote by Friday',
            verdict: 'supported',
          },
        ],
      }),
    ),
  ]);
  expect(bundles[0]?.items[0]?.proposedPayload).toEqual({
    canonicalName: 'Send the Acme renewal quote',
    dueAt: '2026-06-05T00:00:00.000Z',
  });
  expect(claims.taskClaims.get('checked-0-0')).toEqual({
    dueAt: {
      rawEventId: ANCHOR,
      assertedAt: ANCHOR_AT.toISOString(),
      value: '2026-06-05T00:00:00.000Z',
    },
  });
  expect(claims.quotes.get('checked-0-0')).toEqual([
    { rawEventId: ANCHOR, quote: 'send the Acme renewal quote by Friday' },
  ]);
});

test('a supported claim whose quote is not in its cited row grounds nothing', () => {
  const claim = { field: 'assignee' as const, verdict: 'supported' as const };
  for (const support of [
    { ...claim, rawEventId: ANCHOR, quote: 'Bob has agreed to own the quote' },
    // The span exists, but in a different row than the one cited.
    { ...claim, rawEventId: EARLIER, quote: 'Bob will send the Acme renewal quote' },
    { ...claim, rawEventId: ACME, quote: 'Bob will send the Acme renewal quote' },
  ]) {
    const { bundles, claims } = grounding()([
      bundle(
        task({
          proposedPayload: { canonicalName: 'Send the Acme renewal quote', assigneeName: 'Bob' },
          grounding: [support],
        }),
      ),
    ]);
    expect(bundles[0]?.items[0]?.proposedPayload).toEqual({
      canonicalName: 'Send the Acme renewal quote',
    });
    expect(claims.taskClaims.size).toBe(0);
  }
});

test('an update whose only change is unsupported is dropped, and a supported status is recorded', () => {
  const objects = [
    { id: TASK, type: 'task', canonicalName: 'Onboarding deck', aliases: [] },
  ] as unknown as CleanupObjectRow[];
  const update = task({
    operation: 'update',
    targetId: TASK,
    title: 'Onboarding deck',
    proposedPayload: { status: 'done' },
  });
  const tentative = grounding(objects)([
    bundle({
      ...update,
      grounding: [
        { field: 'status', rawEventId: EARLIER, quote: EARLIER_TEXT, verdict: 'tentative' },
      ],
    }),
  ]);
  expect(tentative.bundles[0]?.items).toEqual([]);
  expect(tentative.claims.lifecycleAuditIds.size).toBe(0);

  const supported = grounding(objects)([
    bundle({
      ...update,
      grounding: [
        { field: 'status', rawEventId: EARLIER, quote: EARLIER_TEXT, verdict: 'supported' },
      ],
    }),
  ]);
  expect(supported.bundles[0]?.items[0]?.proposedPayload).toEqual({ status: 'done' });
  expect([...supported.claims.lifecycleAuditIds]).toEqual(['checked-0-0']);
  expect(supported.claims.taskClaims.get('checked-0-0')?.status).toMatchObject({
    rawEventId: EARLIER,
    assertedAt: EARLIER_AT.toISOString(),
  });
});

test('a verified customer claim links a new task to that existing company', () => {
  const { bundles, claims } = grounding()([
    bundle(
      task({
        grounding: [
          {
            field: 'customer',
            rawEventId: ANCHOR,
            quote: 'Acme is our customer.',
            value: ACME,
            verdict: 'supported',
          },
        ],
      }),
    ),
  ]);
  const [created, link] = bundles[0]?.items ?? [];
  expect(link).toMatchObject({
    operation: 'create',
    targetKind: 'object_relationship',
    proposedPayload: {
      kind: 'related',
      fromRef: created?.proposedPayload.localRef,
      toEntityId: ACME,
    },
  });
  expect(claims.relationships.get('checked-0-0-customer-link')).toMatchObject({
    rawEventIds: [ANCHOR],
    toName: 'Acme',
  });
});

test('a relationship needs a verified link claim, and a prospect lowers bundle confidence', () => {
  const relationship: SuggestionItemOutput = {
    auditId: 'checked-0-1',
    operation: 'create',
    targetKind: 'object_relationship',
    title: 'Link project to Acme',
    verdict: 'supported',
    proposedPayload: { kind: 'related', fromRef: 'renewal', toEntityId: ACME },
    grounding: [],
  };
  const project = task({
    targetKind: 'object',
    title: 'Acme renewal',
    proposedPayload: { type: 'project', canonicalName: 'Acme renewal', localRef: 'renewal' },
    grounding: [
      { field: 'prospect', rawEventId: EARLIER, quote: EARLIER_TEXT, verdict: 'tentative' },
    ],
  });
  const unlinked = grounding()([bundle(project, relationship)]);
  expect(unlinked.bundles[0]?.items.map((item) => item.targetKind)).toEqual(['object']);
  expect(unlinked.bundles[0]?.confidence).toBe('low');
  expect(unlinked.bundles[0]?.items[0]?.proposedPayload.status).toBe('planning');

  const linked = grounding()([
    bundle(project, {
      ...relationship,
      grounding: [
        {
          field: 'customer',
          rawEventId: ANCHOR,
          quote: 'Acme is our customer.',
          verdict: 'supported',
        },
      ],
    }),
  ]);
  expect(linked.bundles[0]?.items).toHaveLength(2);
  expect(linked.claims.relationships.get('checked-0-1')).toEqual({
    rawEventIds: [ANCHOR],
    fromName: 'Acme renewal',
    toName: 'Acme',
    payload: { kind: 'related', fromRef: 'renewal', toEntityId: ACME },
  });
});
