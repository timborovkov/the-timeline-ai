import { getEnv } from '#src/env.js';
import { getAudioBucket, getDocumentsBucket, getS3Client, putObject } from '#src/s3/index.js';
import type { SlackIngestDeps } from '#src/slack/dispatcher.js';

export function slackCaptureDeps() {
  const env = getEnv();
  const s3Ready = Boolean(
    env.S3_ENDPOINT &&
    env.S3_REGION &&
    env.S3_ACCESS_KEY_ID &&
    env.S3_SECRET_ACCESS_KEY &&
    env.REDIS_URL,
  );
  const audioReady = s3Ready && Boolean(env.S3_BUCKET_AUDIO);
  const documentsReady = s3Ready && Boolean(env.S3_BUCKET_DOCUMENTS);
  const deps = {
    audio: audioReady
      ? {
          async upload(input: { key: string; body: Buffer; contentType: string }) {
            await putObject(getS3Client(), {
              bucket: getAudioBucket(),
              key: input.key,
              body: input.body,
              contentType: input.contentType,
            });
          },
          async enqueueTranscribe(input: { rawEventId: string; teamId: string; audioKey: string }) {
            const queue = await import('#src/queue/index.js');
            await queue.enqueueTranscribeJob(input);
          },
          buildAudioKey(input: {
            teamId: string;
            conversationId: string;
            messageTs: string;
            fileId: string;
            extension: string;
          }) {
            return `teams/${input.teamId}/slack/${input.conversationId}/${input.messageTs}-${input.fileId}.${input.extension}`;
          },
        }
      : undefined,
    documents: documentsReady
      ? {
          async upload(input: { key: string; body: Buffer; contentType: string }) {
            await putObject(getS3Client(), {
              bucket: getDocumentsBucket(),
              key: input.key,
              body: input.body,
              contentType: input.contentType,
            });
          },
          async enqueueExtract(input: { documentVersionId: string; teamId: string }) {
            const queue = await import('#src/queue/index.js');
            await queue.enqueueDocumentExtractJob(input);
          },
        }
      : undefined,
    extract: env.REDIS_URL
      ? {
          async enqueueExtract(input: { rawEventId: string; teamId: string }) {
            const queue = await import('#src/queue/index.js');
            await queue.enqueueExtractJob(input);
          },
        }
      : undefined,
    embed: env.REDIS_URL
      ? {
          async enqueueEmbed(input: { rawEventId: string; teamId: string }) {
            const queue = await import('#src/queue/index.js');
            await queue.enqueueEmbedJob(input);
          },
        }
      : undefined,
    suggestions: env.REDIS_URL
      ? {
          async enqueueSuggestion(input: { rawEventId: string; teamId: string }) {
            const queue = await import('#src/queue/index.js');
            await queue.enqueueSuggestionJob(input);
          },
        }
      : undefined,
  };
  return {
    ...(deps.audio ? { audio: deps.audio } : {}),
    ...(deps.documents ? { documents: deps.documents } : {}),
    ...(deps.extract ? { extract: deps.extract } : {}),
    ...(deps.embed ? { embed: deps.embed } : {}),
    ...(deps.suggestions ? { suggestions: deps.suggestions } : {}),
  } satisfies Omit<SlackIngestDeps, 'db'>;
}
