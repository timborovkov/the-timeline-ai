import { expect, vi } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { previewWorkspaceUpdate } from '#src/messaging/digest.js';
import type { TeamScope } from '#src/team-scope.js';
import type { TimelineMomentHeaderRow } from '#src/timeline-moments/header.js';

const windowStart = new Date('2026-06-14T00:00:00Z');
const windowEnd = new Date('2026-06-15T00:00:00Z');

function event(id: string, hour: number, text: string) {
  return {
    id,
    teamId: 'team-1',
    authorUserId: null,
    source: 'telegram' as const,
    occurredAt: new Date(`2026-06-14T${String(hour).padStart(2, '0')}:00:00Z`),
    createdAt: new Date(`2026-06-14T${String(hour).padStart(2, '0')}:00:00Z`),
    sourceMetadata: { tg_chat_id: `-${id}`, tg_chat_title: `Chat ${id}` },
    contentText: text,
    contentAudioUrl: null,
    visibility: 'team' as const,
    visibilityUserIds: null,
    visibilityOwnerUserId: null,
  };
}

function header(id: string, eventCount: number, aiTitle: string): TimelineMomentHeaderRow {
  return {
    id,
    momentKey: `chat:${id}`,
    kind: 'conversation',
    eventClass: 'conversation',
    visualWeight: 'standard',
    source: 'telegram',
    sourceLabel: 'Telegram',
    actorLabel: '',
    contextLabel: '',
    deterministicTitle: `Stored title for ${id}`,
    deterministicSubtitle: null,
    deterministicPreview: null,
    aiTitle,
    aiSummary: `Stored summary for ${id}`,
    startedAt: windowStart,
    endedAt: windowEnd,
    eventCount,
    metadata: { family: 'chat_session' },
  };
}

async function promptMoments(input: {
  events: ReturnType<typeof event>[];
  moments: TimelineMomentHeaderRow[];
  momentIdByEventId: Record<string, string>;
}) {
  const summarize = vi.fn().mockResolvedValue('Summary.');
  const scope = {
    objects: { listObjects: vi.fn().mockResolvedValue([]) },
    timeline: {
      team: vi.fn().mockResolvedValue({ name: 'TestTeam' }),
      listEvents: vi.fn().mockResolvedValueOnce(input.events).mockResolvedValueOnce([]),
      listMomentsForEvents: vi.fn().mockResolvedValue({
        moments: input.moments,
        momentIdByEventId: input.momentIdByEventId,
      }),
    },
  } as unknown as TeamScope;
  const payload = await previewWorkspaceUpdate(
    scope,
    { windowStart, windowEnd },
    'UTC',
    { cadence: 'daily', focus: 'balanced' },
    summarize,
  );
  const prompt = JSON.parse(String(summarize.mock.calls[0]?.[0])) as {
    visibleMoments: { title: string; summary: string | null }[];
  };
  return { payload, moments: prompt.visibleMoments };
}

describe('workspace update moments', () => {
  it('uses stored headlines only for moments wholly inside the window', async () => {
    const { moments } = await promptMoments({
      events: [event('a', 10, 'Pilot launch is confirmed'), event('b', 9, 'Budget review moved')],
      moments: [
        header('whole', 1, 'Pilot launch confirmed'),
        header('partial', 5, 'Week of budget fights'),
      ],
      momentIdByEventId: { a: 'whole', b: 'partial' },
    });
    // Moment text reaches the model fenced as untrusted source content.
    expect(moments.map((moment) => moment.title)).toContain(
      '<external_content source="timeline-moment">Pilot launch confirmed</external_content>',
    );
    // Four of the partial moment's events fall outside the window; its stored text would report them.
    expect(JSON.stringify(moments)).not.toContain('Week of budget fights');
    expect(JSON.stringify(moments)).not.toContain('Stored summary for partial');
    expect(moments).toHaveLength(2);
  });

  it('still digests window events that have no projected moment yet', async () => {
    const { payload, moments } = await promptMoments({
      events: [
        event('a', 10, 'Pilot launch is confirmed'),
        event('late', 11, 'Contract signed today'),
      ],
      moments: [header('whole', 1, 'Pilot launch confirmed')],
      momentIdByEventId: { a: 'whole' },
    });
    expect(moments).toHaveLength(2);
    expect(JSON.stringify(moments)).toContain('Contract signed today');
    expect(payload?.evidenceIds).toEqual(expect.arrayContaining(['a', 'late']));
  });
});
