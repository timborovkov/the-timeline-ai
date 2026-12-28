import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
/**
 * S3 object wrapper tests. These cover the command shapes and memory safety
 * boundaries around uploads, downloads, metadata reads, and signed URLs.
 */

const fakes = vi.hoisted(() => ({
  signedUrlCalls: [] as { command: unknown; options: unknown }[],
}));

class FakeCommand {
  input: unknown;
  constructor(input: unknown) {
    this.input = input;
  }
}

class GetObjectCommand extends FakeCommand {}
class HeadObjectCommand extends FakeCommand {}
class PutObjectCommand extends FakeCommand {}
class DeleteObjectCommand extends FakeCommand {}
class CreateMultipartUploadCommand extends FakeCommand {}
class UploadPartCommand extends FakeCommand {}
class CompleteMultipartUploadCommand extends FakeCommand {}
class AbortMultipartUploadCommand extends FakeCommand {}

await vi.mock(
  import.meta.resolve('@aws-sdk/client-s3'),
  () => ({
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CreateMultipartUploadCommand,
    DeleteObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    PutObjectCommand,
    UploadPartCommand,
  }),
  () => import('@aws-sdk/client-s3'),
);

await vi.mock(
  import.meta.resolve('@aws-sdk/s3-request-presigner'),
  () => ({
    getSignedUrl: vi.fn((_client: unknown, command: unknown, options: unknown) => {
      fakes.signedUrlCalls.push({ command, options });
      return Promise.resolve('https://signed.example.test/url');
    }),
  }),
  () => import('@aws-sdk/s3-request-presigner'),
);

const { Readable } = await import('node:stream');

interface SentCommand {
  input: Record<string, unknown>;
  constructor: { name: string };
}

function makeClient(handler: (command: SentCommand) => unknown): {
  send: (command: unknown) => unknown;
} {
  return {
    send(command: unknown) {
      return handler(command as SentCommand);
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.signedUrlCalls = [];
});

describe('S3 object helpers', () => {
  it('heads objects with content metadata and uploads with content type', async () => {
    const { deleteObject, headObject, putObject } = await import('./objects.js');
    const sent: SentCommand[] = [];
    const client = makeClient((command) => {
      sent.push(command);
      if (command.constructor.name === 'HeadObjectCommand') {
        return { ContentLength: 123, ContentType: 'text/plain' };
      }
      return {};
    });

    await expect(headObject(client as never, 'bucket', 'key.txt')).resolves.toEqual({
      contentLength: 123,
      contentType: 'text/plain',
    });
    await putObject(client as never, {
      bucket: 'bucket',
      key: 'key.txt',
      body: Buffer.from('hello'),
      contentType: 'text/plain',
    });

    expect(sent[0]).toBeInstanceOf(HeadObjectCommand);
    expect(sent[0]?.input).toEqual({ Bucket: 'bucket', Key: 'key.txt' });
    expect(sent[1]).toBeInstanceOf(PutObjectCommand);
    expect(sent[1]?.input).toMatchObject({
      Bucket: 'bucket',
      Key: 'key.txt',
      ContentType: 'text/plain',
    });

    await deleteObject(client as never, 'bucket', 'key.txt');
    expect(sent[2]).toBeInstanceOf(DeleteObjectCommand);
    expect(sent[2]?.input).toEqual({ Bucket: 'bucket', Key: 'key.txt' });
  });

  it('uploads a streamed body in order without waiting for all of it', async () => {
    const { putObjectStream } = await import('./objects.js');
    const mebibyte = 1024 * 1024;
    const events: string[] = [];
    const uploaded: Buffer[] = [];
    let completed: unknown;
    const client = makeClient((command) => {
      if (command instanceof CreateMultipartUploadCommand) return { UploadId: 'upload-1' };
      if (command instanceof UploadPartCommand) {
        const { Body, PartNumber } = command.input as { Body: Buffer; PartNumber: number };
        uploaded.push(Body);
        events.push(`part ${String(PartNumber)}`);
        return { ETag: `etag-${String(PartNumber)}` };
      }
      if (command instanceof CompleteMultipartUploadCommand) completed = command.input;
      return {};
    });
    const chunks = [Buffer.alloc(8 * mebibyte, 'a'), Buffer.from('tail')];

    await putObjectStream(client as never, {
      bucket: 'exports',
      key: 'archive.zip',
      body: (async function* () {
        for (const [index, chunk] of chunks.entries()) {
          events.push(`read ${String(index + 1)}`);
          yield await Promise.resolve(chunk);
        }
      })(),
    });

    expect(events).toEqual(['read 1', 'part 1', 'read 2', 'part 2']);
    expect(Buffer.concat(uploaded).equals(Buffer.concat(chunks))).toBe(true);
    expect(completed).toMatchObject({
      Key: 'archive.zip',
      UploadId: 'upload-1',
      MultipartUpload: {
        Parts: [
          { ETag: 'etag-1', PartNumber: 1 },
          { ETag: 'etag-2', PartNumber: 2 },
        ],
      },
    });
  });

  it('discards a streamed upload whose body fails partway', async () => {
    const { putObjectStream } = await import('./objects.js');
    const sent: SentCommand[] = [];
    const client = makeClient((command) => {
      sent.push(command);
      return Promise.resolve(
        command instanceof CreateMultipartUploadCommand ? { UploadId: 'upload-1' } : {},
      );
    });

    await expect(
      putObjectStream(client as never, {
        bucket: 'exports',
        key: 'archive.zip',
        body: (async function* () {
          yield await Promise.resolve(Buffer.from('partial'));
          throw new Error('database went away');
        })(),
      }),
    ).rejects.toThrow('database went away');

    expect(sent.some((command) => command instanceof CompleteMultipartUploadCommand)).toBe(false);
    expect(sent.at(-1)).toBeInstanceOf(AbortMultipartUploadCommand);
    expect(sent.at(-1)?.input).toMatchObject({ Key: 'archive.zip', UploadId: 'upload-1' });
  });

  it('reads object bodies, preserves content type, and rejects empty or oversize bodies', async () => {
    const { getObjectBuffer } = await import('./objects.js');
    const okClient = makeClient(() => ({
      Body: Readable.from([Buffer.from('hello'), Buffer.from(' world')]),
      ContentType: 'audio/webm',
    }));

    await expect(getObjectBuffer(okClient as never, 'audio', 'memo.webm', 32)).resolves.toEqual({
      body: Buffer.from('hello world'),
      contentType: 'audio/webm',
    });

    const emptyClient = makeClient(() => ({}));
    await expect(getObjectBuffer(emptyClient as never, 'audio', 'missing.webm')).rejects.toThrow(
      'S3 object empty: audio/missing.webm',
    );

    const largeClient = makeClient(() => ({ Body: Readable.from([Buffer.alloc(10)]) }));
    await expect(getObjectBuffer(largeClient as never, 'audio', 'huge.webm', 5)).rejects.toThrow(
      'exceeds 5 bytes',
    );
  });

  it('signs GET and PUT commands with the requested TTL and content type', async () => {
    const { getSignedGetObjectUrl, getSignedPutObjectUrl } = await import('./objects.js');
    const client = makeClient(() => ({}));

    await expect(getSignedGetObjectUrl(client as never, 'bucket', 'file.txt', 90)).resolves.toBe(
      'https://signed.example.test/url',
    );
    await expect(
      getSignedPutObjectUrl(client as never, 'bucket', 'file.txt', 'text/plain', 120),
    ).resolves.toBe('https://signed.example.test/url');

    expect(fakes.signedUrlCalls[0]).toMatchObject({
      command: { input: { Bucket: 'bucket', Key: 'file.txt' } },
      options: { expiresIn: 90 },
    });
    expect(fakes.signedUrlCalls[1]).toMatchObject({
      command: { input: { Bucket: 'bucket', Key: 'file.txt', ContentType: 'text/plain' } },
      options: { expiresIn: 120 },
    });
  });
});
