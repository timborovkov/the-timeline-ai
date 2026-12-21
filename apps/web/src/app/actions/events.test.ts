import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
/**
 * Server-action tests for event capture. The shared timeline scope owns the
 * real DB behavior; these tests pin the action contract around auth, schema
 * validation, upload-key ownership, queue degradation, cache invalidation, and
 * warnings returned to the UI.
 */

const fakes = vi.hoisted(() => ({
  fakeAuth: vi.fn(),
  fakeResolveActiveTeam: vi.fn(),
  fakeRequireMembership: vi.fn(),
  fakeCreateEvent: vi.fn(),
  fakeRemoveConversationalMessage: vi.fn(),
  fakeSafeMarkOnboardingStep: vi.fn(),
  fakeDeleteCacheKey: vi.fn(),
  fakeGetSignedPutObjectUrl: vi.fn(),
  fakeRevalidatePath: vi.fn(),
  fakeEnqueueExtractJob: vi.fn(),
  fakeEnqueueEmbedJob: vi.fn(),
  fakeEnqueueSuggestionJob: vi.fn(),
  fakeEnqueueTranscribeJob: vi.fn(),
  fakeAdmitSource: vi.fn(),
  fakeAdmitAudio: vi.fn(),
  fakeDbUpdate: vi.fn(),
  fakeDbSet: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@timeline/shared/billing'),
  async () => ({
    ...(await import('@timeline/shared/billing')),
    admitAcceptedSourceEnrichment: fakes.fakeAdmitSource,
    admitAudioTranscription: fakes.fakeAdmitAudio,
  }),
  () => import('@timeline/shared/billing'),
);
await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: fakes.fakeAuth }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@/lib/active-team'),
  () => ({ resolveActiveTeam: fakes.fakeResolveActiveTeam }),
  () => import('@/lib/active-team'),
);
await vi.mock(
  import.meta.resolve('@/lib/onboarding'),
  () => ({ safeMarkOnboardingStep: fakes.fakeSafeMarkOnboardingStep }),
  () => import('@/lib/onboarding'),
);
await vi.mock(
  import.meta.resolve('@/lib/queue'),
  () => ({
    requireRedisQueue: vi.fn().mockResolvedValue({
      enqueueExtractJob: fakes.fakeEnqueueExtractJob,
      enqueueEmbedJob: fakes.fakeEnqueueEmbedJob,
      enqueueSuggestionJob: fakes.fakeEnqueueSuggestionJob,
      enqueueTranscribeJob: fakes.fakeEnqueueTranscribeJob,
    }),
  }),
  () => import('@/lib/queue'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: { update: fakes.fakeDbUpdate } }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('next/cache'),
  () => ({ revalidatePath: fakes.fakeRevalidatePath }),
  () => import('next/cache'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/cache'),
  () => ({
    cacheKey: (parts: string[]) => parts.join(':'),
    deleteCacheKey: fakes.fakeDeleteCacheKey,
  }),
  () => import('@timeline/shared/cache'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/logger'),
  () => ({
    childLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
  }),
  () => import('@timeline/shared/logger'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/s3'),
  () => ({
    getAudioBucket: () => 'audio-test',
    getS3PresignClient: () => ({}),
    getSignedPutObjectUrl: fakes.fakeGetSignedPutObjectUrl,
  }),
  () => import('@timeline/shared/s3'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      requireMembership: fakes.fakeRequireMembership,
      timeline: {
        createEvent: fakes.fakeCreateEvent,
        removeConversationalMessage: fakes.fakeRemoveConversationalMessage,
      },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);

const {
  createAudioEventAction,
  createTextEventAction,
  removeConversationalEventAction,
  requestAudioUploadAction,
} = await import('@/app/actions/events');

const TEAM_ID = '11111111-1111-1111-1111-111111111111';
const USER_ID = '22222222-2222-2222-2222-222222222222';
const RAW_EVENT_ID = '33333333-3333-4333-8333-333333333333';

function form(values: Record<string, string | string[]>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(values)) {
    for (const item of Array.isArray(value) ? value : [value]) fd.append(key, item);
  }
  return fd;
}

function mockDbUpdateSuccess(): void {
  fakes.fakeDbUpdate.mockReturnValue({
    set: fakes.fakeDbSet.mockImplementation(() => ({
      where: vi.fn(() => Promise.resolve()),
    })),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.fakeAuth.mockResolvedValue({ user: { id: USER_ID } });
  fakes.fakeResolveActiveTeam.mockResolvedValue({ active: { teamId: TEAM_ID } });
  fakes.fakeRequireMembership.mockResolvedValue('member');
  fakes.fakeCreateEvent.mockResolvedValue({ id: RAW_EVENT_ID, teamId: TEAM_ID });
  fakes.fakeRemoveConversationalMessage.mockResolvedValue(true);
  fakes.fakeGetSignedPutObjectUrl.mockResolvedValue('https://rustfs.test/signed-audio');
  fakes.fakeEnqueueExtractJob.mockResolvedValue(undefined);
  fakes.fakeEnqueueEmbedJob.mockResolvedValue(undefined);
  fakes.fakeEnqueueSuggestionJob.mockResolvedValue(undefined);
  fakes.fakeEnqueueTranscribeJob.mockResolvedValue(undefined);
  fakes.fakeAdmitSource.mockResolvedValue(true);
  fakes.fakeAdmitAudio.mockResolvedValue(true);
  fakes.fakeDeleteCacheKey.mockResolvedValue(undefined);
  fakes.fakeSafeMarkOnboardingStep.mockResolvedValue(undefined);
  mockDbUpdateSuccess();
});

describe('createTextEventAction', () => {
  it('requires a signed-in user and active team before touching scope', async () => {
    fakes.fakeAuth.mockResolvedValue(null);

    await expect(createTextEventAction({}, form({ text: 'hello' }))).resolves.toEqual({
      error: 'Not signed in',
    });
    expect(fakes.fakeCreateEvent).not.toHaveBeenCalled();

    fakes.fakeAuth.mockResolvedValue({ user: { id: USER_ID } });
    fakes.fakeResolveActiveTeam.mockResolvedValue({ active: null });
    await expect(createTextEventAction({}, form({ text: 'hello' }))).resolves.toEqual({
      error: 'No active team',
    });
    expect(fakes.fakeCreateEvent).not.toHaveBeenCalled();
  });

  it('takes the last visibility value, skips team AI stages and embeds for the author only', async () => {
    const result = await createTextEventAction(
      {},
      form({ text: 'Private note', visibility: ['team', 'private'] }),
    );

    expect(result.ok).toBe(true);
    const createInput = fakes.fakeCreateEvent.mock.calls[0]?.[0] as unknown;
    expect(createInput).toMatchObject({
      contentText: 'Private note',
      visibility: 'private',
      visibilityOwnerUserId: USER_ID,
      sourceMetadata: {
        extraction_skipped_reason: 'visibility=private',
        suggestions_skipped_reason: 'visibility=private',
      },
    });
    expect((createInput as { sourceMetadata: object }).sourceMetadata).not.toHaveProperty(
      'embedding_skipped_reason',
    );
    expect(result.warning).toBeUndefined();
    expect(fakes.fakeEnqueueExtractJob).not.toHaveBeenCalled();
    expect(fakes.fakeEnqueueEmbedJob).toHaveBeenCalledTimes(1);
    expect(fakes.fakeEnqueueSuggestionJob).not.toHaveBeenCalled();
    expect(fakes.fakeDbUpdate).not.toHaveBeenCalled();
    expect(fakes.fakeSafeMarkOnboardingStep).toHaveBeenCalledWith(expect.anything(), 'first_note');
    expect(fakes.fakeDeleteCacheKey).toHaveBeenCalledWith(`onboarding:${TEAM_ID}:${USER_ID}`);
  });

  it('drops the cached checklist only after the first-note step is written', async () => {
    let finishMark: (completed: boolean) => void = () => undefined;
    fakes.fakeSafeMarkOnboardingStep.mockReturnValue(
      new Promise<boolean>((resolve) => {
        finishMark = resolve;
      }),
    );

    const pending = createTextEventAction({}, form({ text: 'First note' }));
    await vi.waitFor(() => {
      expect(fakes.fakeSafeMarkOnboardingStep).toHaveBeenCalled();
    });
    expect(fakes.fakeDeleteCacheKey).not.toHaveBeenCalled();

    finishMark(true);
    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(fakes.fakeDeleteCacheKey).toHaveBeenCalledWith(`onboarding:${TEAM_ID}:${USER_ID}`);
  });

  it('returns ok with a durable warning when queue handoff fails after the row commits', async () => {
    fakes.fakeEnqueueExtractJob.mockRejectedValue(new Error('redis down'));
    fakes.fakeEnqueueEmbedJob.mockRejectedValue(new Error('redis down'));
    fakes.fakeEnqueueSuggestionJob.mockRejectedValue(new Error('redis down'));

    const result = await createTextEventAction({}, form({ text: 'Still save this' }));

    expect(result.ok).toBe(true);
    expect(result.warning).toContain(
      'structured extraction and semantic search need attention before structured facts and search are fully available.',
    );
    expect(result.warning).toContain(
      'Approval suggestions need attention before approvals can be proposed.',
    );
    expect(result.warning).not.toContain(
      'approval suggestions need attention before this is fully searchable',
    );
    expect(fakes.fakeDbUpdate).toHaveBeenCalledTimes(3);
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/timeline');
  });

  it('stores the note without enrichment when accepted-source admission is denied', async () => {
    fakes.fakeAdmitSource.mockResolvedValue(false);

    const result = await createTextEventAction({}, form({ text: 'Still save this' }));

    expect(result.ok).toBe(true);
    expect(result.warning).toContain('accepted-source allowance');
    expect(fakes.fakeEnqueueExtractJob).not.toHaveBeenCalled();
    expect(fakes.fakeEnqueueEmbedJob).not.toHaveBeenCalled();
    expect(fakes.fakeEnqueueSuggestionJob).not.toHaveBeenCalled();
  });

  it('admits a private note before embedding it and defers embedding when admission is denied', async () => {
    const order: string[] = [];
    fakes.fakeAdmitSource.mockImplementation(() => {
      order.push('admit');
      return Promise.resolve(true);
    });
    fakes.fakeEnqueueEmbedJob.mockImplementation(() => {
      order.push('embed');
      return Promise.resolve();
    });

    await createTextEventAction({}, form({ text: 'Private note', visibility: 'private' }));
    expect(order).toEqual(['admit', 'embed']);
    expect(fakes.fakeAdmitSource).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: TEAM_ID, userId: USER_ID, rawEventId: RAW_EVENT_ID }),
    );

    vi.clearAllMocks();
    fakes.fakeCreateEvent.mockResolvedValue({ id: RAW_EVENT_ID, teamId: TEAM_ID });
    fakes.fakeAdmitSource.mockResolvedValue(false);

    const denied = await createTextEventAction(
      {},
      form({ text: 'Private note', visibility: 'private' }),
    );

    expect(denied.ok).toBe(true);
    expect(denied.warning).toContain('accepted-source allowance');
    expect(fakes.fakeCreateEvent).toHaveBeenCalledWith(
      expect.objectContaining({ contentText: 'Private note', visibility: 'private' }),
    );
    expect(fakes.fakeEnqueueEmbedJob).not.toHaveBeenCalled();
    expect(fakes.fakeEnqueueExtractJob).not.toHaveBeenCalled();
    expect(fakes.fakeEnqueueSuggestionJob).not.toHaveBeenCalled();
  });
});

describe('removeConversationalEventAction', () => {
  it('returns typed errors without mutating when authentication or input is invalid', async () => {
    fakes.fakeAuth.mockResolvedValue(null);
    await expect(removeConversationalEventAction({}, form({ id: RAW_EVENT_ID }))).resolves.toEqual({
      error: 'Not signed in',
    });
    expect(fakes.fakeRemoveConversationalMessage).not.toHaveBeenCalled();

    fakes.fakeAuth.mockResolvedValue({ user: { id: USER_ID } });
    await expect(removeConversationalEventAction({}, form({ id: 'not-an-id' }))).resolves.toEqual({
      error: 'Invalid evidence item',
    });
    expect(fakes.fakeRemoveConversationalMessage).not.toHaveBeenCalled();
  });

  it('reports missing evidence and revalidates source truth only after a successful tombstone', async () => {
    fakes.fakeRemoveConversationalMessage.mockResolvedValueOnce(false);
    await expect(removeConversationalEventAction({}, form({ id: RAW_EVENT_ID }))).resolves.toEqual({
      error: 'Evidence item not found or already removed',
    });
    expect(fakes.fakeRevalidatePath).not.toHaveBeenCalled();

    fakes.fakeRemoveConversationalMessage.mockResolvedValueOnce(true);
    await expect(removeConversationalEventAction({}, form({ id: RAW_EVENT_ID }))).resolves.toEqual({
      ok: true,
    });
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/timeline');
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app');
  });

  it('returns a retryable public error when tombstoning fails', async () => {
    fakes.fakeRemoveConversationalMessage.mockRejectedValueOnce(new Error('database offline'));

    const result = await removeConversationalEventAction({}, form({ id: RAW_EVENT_ID }));

    expect(result.error).toMatch(/^Could not remove this evidence item\. Try again\. Reference: /);
    expect(fakes.fakeRevalidatePath).not.toHaveBeenCalled();
  });
});

describe('audio event actions', () => {
  it('requestAudioUploadAction validates MIME type before signing and returns a user-scoped key', async () => {
    await expect(requestAudioUploadAction('text/plain')).resolves.toEqual({
      ok: false,
      error: 'Invalid audio type',
    });
    expect(fakes.fakeGetSignedPutObjectUrl).not.toHaveBeenCalled();

    const result = await requestAudioUploadAction('audio/webm');

    expect(result).toMatchObject({
      ok: true,
      url: 'https://rustfs.test/signed-audio',
      contentType: 'audio/webm',
    });
    expect(result.key).toMatch(new RegExp(`^teams/${TEAM_ID}/web/${USER_ID}/.+\\.webm$`));
    expect(fakes.fakeGetSignedPutObjectUrl).toHaveBeenCalledWith(
      expect.anything(),
      'audio-test',
      result.key,
      'audio/webm',
    );
  });

  it('createAudioEventAction rejects upload keys outside the signed user prefix', async () => {
    const result = await createAudioEventAction({
      key: `teams/${TEAM_ID}/web/not-${USER_ID}/audio.webm`,
      mimeType: 'audio/webm',
      visibility: 'team',
    });

    expect(result).toEqual({ ok: false, error: 'Invalid upload key' });
    expect(fakes.fakeCreateEvent).not.toHaveBeenCalled();
  });

  it('createAudioEventAction saves the row and warns when transcription enqueue fails', async () => {
    fakes.fakeEnqueueTranscribeJob.mockRejectedValue(new Error('redis down'));
    const key = `teams/${TEAM_ID}/web/${USER_ID}/audio.webm`;

    const result = await createAudioEventAction({
      key,
      mimeType: 'audio/webm',
      durationSec: 12,
      visibility: 'private',
    });

    expect(result.ok).toBe(true);
    expect(result.warning).toContain('Transcription queue is unreachable');
    expect(fakes.fakeCreateEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        contentAudioUrl: key,
        visibility: 'private',
        sourceMetadata: { audio_mime_type: 'audio/webm', audio_duration_sec: 12 },
      }),
    );
    expect(fakes.fakeDbUpdate).toHaveBeenCalledOnce();
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/timeline');
  });

  it('createAudioEventAction stores typed note context on the audio row', async () => {
    const key = `teams/${TEAM_ID}/web/${USER_ID}/audio.webm`;

    const result = await createAudioEventAction({
      key,
      mimeType: 'audio/webm',
      noteText: "Today's Nexia meetings voice recording",
      durationSec: 12,
      visibility: 'team',
    });

    expect(result).toEqual({ ok: true });
    expect(fakes.fakeCreateEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        contentText: "Today's Nexia meetings voice recording",
        contentAudioUrl: key,
        sourceMetadata: {
          audio_mime_type: 'audio/webm',
          audio_note_text: "Today's Nexia meetings voice recording",
          audio_duration_sec: 12,
        },
      }),
    );
    expect(fakes.fakeAdmitAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: TEAM_ID,
        userId: USER_ID,
        rawEventId: RAW_EVENT_ID,
      }),
    );
    expect(fakes.fakeEnqueueTranscribeJob).toHaveBeenCalledWith({
      rawEventId: RAW_EVENT_ID,
      teamId: TEAM_ID,
      audioKey: key,
    });
  });

  it('stores the audio without transcription when accepted-source admission is denied', async () => {
    fakes.fakeAdmitAudio.mockResolvedValue(false);
    const key = `teams/${TEAM_ID}/web/${USER_ID}/audio.webm`;

    const result = await createAudioEventAction({
      key,
      mimeType: 'audio/webm',
      visibility: 'team',
    });

    expect(result.ok).toBe(true);
    expect(result.warning).toContain('accepted-source allowance');
    expect(fakes.fakeEnqueueTranscribeJob).not.toHaveBeenCalled();
  });
});
