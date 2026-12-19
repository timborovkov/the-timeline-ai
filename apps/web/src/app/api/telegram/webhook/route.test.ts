import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
const ENV_BACKUP = { ...process.env };

interface TelegramDispatcherDeps {
  audio?: {
    upload(input: { key: string; body: Buffer; contentType: string }): Promise<void>;
    enqueueTranscribe(input: {
      rawEventId: string;
      teamId: string;
      audioKey: string;
    }): Promise<void>;
    buildAudioKey(input: {
      teamId: string;
      chatId: number;
      messageId: number;
      fileId: string;
      extension: string;
    }): string;
  };
  documents?: {
    upload(input: { key: string; body: Buffer; contentType: string }): Promise<void>;
    enqueueExtract(input: { documentVersionId: string; teamId: string }): Promise<void>;
  };
  extract?: { enqueueExtract(input: { rawEventId: string; teamId: string }): Promise<void> };
  embed?: { enqueueEmbed(input: { rawEventId: string; teamId: string }): Promise<void> };
  suggestions?: {
    enqueueSuggestion(input: { rawEventId: string; teamId: string }): Promise<void>;
  };
}

const fakes = vi.hoisted(() => ({
  handleUpdate: vi.fn(),
  requireRedisQueue: vi.fn(),
  enqueueExtractJob: vi.fn(),
  enqueueEmbedJob: vi.fn(),
  enqueueSuggestionJob: vi.fn(),
  enqueueTranscribeJob: vi.fn(),
  enqueueDocumentExtractJob: vi.fn(),
  putObject: vi.fn(),
  getS3Client: vi.fn(() => ({})),
}));

await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@/lib/queue'),
  () => ({
    requireRedisQueue: fakes.requireRedisQueue,
  }),
  () => import('@/lib/queue'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/s3'),
  () => ({
    getAudioBucket: () => 'audio-bucket',
    getDocumentsBucket: () => 'documents-bucket',
    getS3Client: fakes.getS3Client,
    putObject: fakes.putObject,
  }),
  () => import('@timeline/shared/s3'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/logger'),
  () => ({
    childLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
  }),
  () => import('@timeline/shared/logger'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/rate-limit'),
  async () => {
    const actual = await import('@timeline/shared/rate-limit');
    return {
      ...actual,
      checkRateLimit: vi.fn().mockResolvedValue({ ok: true }),
    };
  },
  () => import('@timeline/shared/rate-limit'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/telegram'),
  async () => {
    const actual = await import('@timeline/shared/telegram');
    return {
      ...actual,
      handleUpdate: fakes.handleUpdate,
    };
  },
  () => import('@timeline/shared/telegram'),
);

const { resetEnvForTests } = await import('@timeline/shared/env');

const { POST } = await import('./route.js');

function telegramRequest(secret = 'telegram-secret'): Request {
  return new Request('https://timeline.test/api/telegram/webhook', {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': secret },
    body: JSON.stringify({ update_id: 1, message: { from: { id: 42 }, text: 'hi' } }),
  });
}

beforeEach(() => {
  process.env.TELEGRAM_WEBHOOK_SECRET = 'telegram-secret';
  resetEnvForTests();
  fakes.handleUpdate.mockResolvedValue({ ok: true });
  fakes.requireRedisQueue.mockResolvedValue({
    enqueueExtractJob: fakes.enqueueExtractJob,
    enqueueEmbedJob: fakes.enqueueEmbedJob,
    enqueueSuggestionJob: fakes.enqueueSuggestionJob,
    enqueueTranscribeJob: fakes.enqueueTranscribeJob,
    enqueueDocumentExtractJob: fakes.enqueueDocumentExtractJob,
  });
  fakes.enqueueExtractJob.mockResolvedValue(undefined);
  fakes.enqueueEmbedJob.mockResolvedValue(undefined);
  fakes.enqueueSuggestionJob.mockResolvedValue(undefined);
  fakes.enqueueTranscribeJob.mockResolvedValue(undefined);
  fakes.enqueueDocumentExtractJob.mockResolvedValue(undefined);
  fakes.putObject.mockResolvedValue(undefined);
  vi.clearAllMocks();
});

afterEach(() => {
  process.env = { ...ENV_BACKUP };
  resetEnvForTests();
});

describe('POST /api/telegram/webhook', () => {
  it('returns 503 when disabled and 401 when the secret header is wrong', async () => {
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    resetEnvForTests();
    expect((await POST(telegramRequest())).status).toBe(503);

    process.env.TELEGRAM_WEBHOOK_SECRET = 'telegram-secret';
    resetEnvForTests();
    expect((await POST(telegramRequest('wrong'))).status).toBe(401);
    expect(fakes.handleUpdate).not.toHaveBeenCalled();
  });

  it('rejects an oversized streamed update before dispatch', async () => {
    const response = await POST(
      new Request('https://timeline.test/api/telegram/webhook', {
        method: 'POST',
        headers: { 'x-telegram-bot-api-secret-token': 'telegram-secret' },
        body: 'x'.repeat(2 * 1024 * 1024 + 1),
      }),
    );
    expect(response.status).toBe(413);
    expect(fakes.handleUpdate).not.toHaveBeenCalled();
  });

  it('requests redelivery for infrastructure failures but acknowledges malformed updates', async () => {
    fakes.handleUpdate.mockResolvedValueOnce({ ok: false, retryable: true });
    expect((await POST(telegramRequest())).status).toBe(503);
    fakes.handleUpdate.mockRejectedValueOnce(new Error('database unavailable'));
    expect((await POST(telegramRequest())).status).toBe(503);
    fakes.handleUpdate.mockResolvedValueOnce({ ok: false });
    expect((await POST(telegramRequest())).status).toBe(200);
  });

  it('routes valid Telegram updates to the dispatcher', async () => {
    const response = await POST(telegramRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true });
    expect(fakes.handleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ db: {} }),
      expect.objectContaining({ update_id: 1 }),
    );
  });

  it('passes extract, embed, and suggestion queues to the dispatcher when Redis is configured', async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    resetEnvForTests();
    fakes.handleUpdate.mockImplementation(async (deps: TelegramDispatcherDeps) => {
      await deps.extract?.enqueueExtract({ rawEventId: 'raw-1', teamId: 'team-1' });
      await deps.embed?.enqueueEmbed({ rawEventId: 'raw-1', teamId: 'team-1' });
      await deps.suggestions?.enqueueSuggestion({ rawEventId: 'raw-1', teamId: 'team-1' });
      return { ok: true };
    });

    const response = await POST(telegramRequest());

    expect(response.status).toBe(200);
    expect(fakes.enqueueExtractJob).toHaveBeenCalledWith({ rawEventId: 'raw-1', teamId: 'team-1' });
    expect(fakes.enqueueEmbedJob).toHaveBeenCalledWith({ rawEventId: 'raw-1', teamId: 'team-1' });
    expect(fakes.enqueueSuggestionJob).toHaveBeenCalledWith({
      rawEventId: 'raw-1',
      teamId: 'team-1',
    });
  });

  it('passes audio deps when Redis and audio S3 env are configured', async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.S3_ENDPOINT = 'http://localhost:9000';
    process.env.S3_REGION = 'us-east-1';
    process.env.S3_ACCESS_KEY_ID = 'timeline';
    process.env.S3_SECRET_ACCESS_KEY = 'secret';
    process.env.S3_BUCKET_AUDIO = 'audio-bucket';
    resetEnvForTests();
    fakes.handleUpdate.mockImplementation(async (deps: TelegramDispatcherDeps) => {
      const key = deps.audio?.buildAudioKey({
        teamId: 'team-1',
        chatId: 42,
        messageId: 7,
        fileId: 'voice-file',
        extension: 'ogg',
      });
      await deps.audio?.upload({
        key: key ?? 'missing',
        body: Buffer.from('voice'),
        contentType: 'audio/ogg',
      });
      await deps.audio?.enqueueTranscribe({
        rawEventId: 'raw-voice',
        teamId: 'team-1',
        audioKey: key ?? 'missing',
      });
      return { ok: true };
    });

    const response = await POST(telegramRequest());

    expect(response.status).toBe(200);
    expect(fakes.putObject).toHaveBeenCalledWith(expect.anything(), {
      bucket: 'audio-bucket',
      key: 'teams/team-1/telegram/42/7-voice-file.ogg',
      body: Buffer.from('voice'),
      contentType: 'audio/ogg',
    });
    expect(fakes.enqueueTranscribeJob).toHaveBeenCalledWith({
      rawEventId: 'raw-voice',
      teamId: 'team-1',
      audioKey: 'teams/team-1/telegram/42/7-voice-file.ogg',
    });
  });

  it('passes document deps when Redis and document S3 env are configured', async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.S3_ENDPOINT = 'http://localhost:9000';
    process.env.S3_REGION = 'us-east-1';
    process.env.S3_ACCESS_KEY_ID = 'timeline';
    process.env.S3_SECRET_ACCESS_KEY = 'secret';
    process.env.S3_BUCKET_DOCUMENTS = 'documents-bucket';
    resetEnvForTests();
    fakes.handleUpdate.mockImplementation(async (deps: TelegramDispatcherDeps) => {
      await deps.documents?.upload({
        key: 'teams/team-1/documents/doc-1/v1/photo.jpg',
        body: Buffer.from('jpg'),
        contentType: 'image/jpeg',
      });
      await deps.documents?.enqueueExtract({
        documentVersionId: 'version-1',
        teamId: 'team-1',
      });
      return { ok: true };
    });

    const response = await POST(telegramRequest());

    expect(response.status).toBe(200);
    expect(fakes.putObject).toHaveBeenCalledWith(expect.anything(), {
      bucket: 'documents-bucket',
      key: 'teams/team-1/documents/doc-1/v1/photo.jpg',
      body: Buffer.from('jpg'),
      contentType: 'image/jpeg',
    });
    expect(fakes.enqueueDocumentExtractJob).toHaveBeenCalledWith({
      documentVersionId: 'version-1',
      teamId: 'team-1',
    });
  });

  it('does not pass media deps for partial S3 env but keeps Redis text queues', async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.S3_ENDPOINT = 'http://localhost:9000';
    process.env.S3_REGION = 'us-east-1';
    process.env.S3_BUCKET_AUDIO = 'audio-bucket';
    process.env.S3_BUCKET_DOCUMENTS = 'documents-bucket';
    resetEnvForTests();
    fakes.handleUpdate.mockImplementation(async (deps: TelegramDispatcherDeps) => {
      expect(deps.audio).toBeUndefined();
      expect(deps.documents).toBeUndefined();
      await deps.extract?.enqueueExtract({ rawEventId: 'raw-1', teamId: 'team-1' });
      await deps.embed?.enqueueEmbed({ rawEventId: 'raw-1', teamId: 'team-1' });
      await deps.suggestions?.enqueueSuggestion({ rawEventId: 'raw-1', teamId: 'team-1' });
      return { ok: true };
    });

    const response = await POST(telegramRequest());

    expect(response.status).toBe(200);
    expect(fakes.enqueueTranscribeJob).not.toHaveBeenCalled();
    expect(fakes.enqueueDocumentExtractJob).not.toHaveBeenCalled();
    expect(fakes.enqueueExtractJob).toHaveBeenCalledWith({ rawEventId: 'raw-1', teamId: 'team-1' });
    expect(fakes.enqueueEmbedJob).toHaveBeenCalledWith({ rawEventId: 'raw-1', teamId: 'team-1' });
    expect(fakes.enqueueSuggestionJob).toHaveBeenCalledWith({
      rawEventId: 'raw-1',
      teamId: 'team-1',
    });
  });
});
