import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
const fakes = vi.hoisted(() => ({
  create: vi.fn(),
  snapshotGet: vi.fn(),
  snapshotActivate: vi.fn(),
  delete: vi.fn(),
  uploadFile: vi.fn(),
  downloadFile: vi.fn(),
  getFileDetails: vi.fn(),
  executeCommand: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@daytonaio/sdk'),
  async () => ({
    ...(await import('@daytonaio/sdk')),
    Daytona: class {
      snapshot = {
        get: (...args: unknown[]) => fakes.snapshotGet(...args) as Promise<unknown>,
        activate: (...args: unknown[]) => fakes.snapshotActivate(...args) as Promise<unknown>,
      };
      create(...args: unknown[]): Promise<unknown> {
        return fakes.create(...args) as Promise<unknown>;
      }
    },
  }),
  () => import('@daytonaio/sdk'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared'),
  async () => {
    const actual = await import('@timeline/shared');
    return {
      ...actual,
      getEnv: () => ({
        DAYTONA_API_KEY: 'dtn_test',
        DAYTONA_API_URL: 'https://app.daytona.io/api',
        DAYTONA_TARGET: 'us',
        DAYTONA_SNAPSHOT: 'timeline-document-extract-testpin',
        DAYTONA_SNAPSHOT_ENSURE: true,
        DOCUMENT_EXTRACT_SPARSE_TEXT_CHARS: 500,
        DOCUMENT_EXTRACT_MAX_VISION_PAGES: 20,
      }),
      childLogger: () => ({
        warn: vi.fn(),
        info: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
      }),
    };
  },
  () => import('@timeline/shared'),
);

const {
  daytonaSandboxCreateParams,
  downloadSandboxPageImages,
  extractPdfInDaytonaSandbox,
  MAX_SANDBOX_PAGE_IMAGE_BYTES,
  parseSandboxJsonObject,
} = await import('#src/document-ingestion/daytona.js');

describe('daytonaSandboxCreateParams', () => {
  it('creates sandboxes with networkBlockAll and no secrets surface', () => {
    const params = daytonaSandboxCreateParams('timeline-document-extract');
    expect(params).toMatchObject({
      snapshot: 'timeline-document-extract',
      language: 'python',
      networkBlockAll: true,
      ephemeral: true,
    });
    expect(params).not.toHaveProperty('envVars');
    expect(params).not.toHaveProperty('secrets');
  });
});

describe('parseSandboxJsonObject', () => {
  it('prefers the last JSON object line', () => {
    const parsed = parseSandboxJsonObject('warning: x\n{"ok":true,"text":"hi"}\n');
    expect(parsed).toEqual({ ok: true, text: 'hi' });
  });
});

describe('downloadSandboxPageImages', () => {
  it('throws when any page download fails (fail closed)', async () => {
    const sandbox = {
      fs: {
        getFileDetails: vi
          .fn()
          .mockResolvedValueOnce({ size: 4 })
          .mockResolvedValueOnce({ size: 4 }),
        downloadFile: vi
          .fn()
          .mockResolvedValueOnce(Buffer.from('png1'))
          .mockRejectedValueOnce(new Error('boom')),
      },
    };
    await expect(
      downloadSandboxPageImages(sandbox as never, ['/tmp/a.png', '/tmp/b.png']),
    ).rejects.toThrow(/failed to download sandbox page image/);
  });

  it('returns all images when downloads succeed', async () => {
    const sandbox = {
      fs: {
        getFileDetails: vi
          .fn()
          .mockResolvedValueOnce({ size: 4 })
          .mockResolvedValueOnce({ size: 4 }),
        downloadFile: vi
          .fn()
          .mockResolvedValueOnce(Buffer.from('png1'))
          .mockResolvedValueOnce(Buffer.from('png2')),
      },
    };
    const images = await downloadSandboxPageImages(sandbox as never, ['/tmp/a.png', '/tmp/b.png']);
    expect(images).toHaveLength(2);
  });

  it('rejects an oversized page before downloading it', async () => {
    const downloadFile = vi.fn();
    const sandbox = {
      fs: {
        getFileDetails: vi.fn().mockResolvedValue({ size: MAX_SANDBOX_PAGE_IMAGE_BYTES + 1 }),
        downloadFile,
      },
    };

    await expect(downloadSandboxPageImages(sandbox as never, ['/tmp/huge.png'])).rejects.toThrow(
      /page image exceeds/,
    );
    expect(downloadFile).not.toHaveBeenCalled();
  });

  it('rejects an oversized page set before downloading any image', async () => {
    const downloadFile = vi.fn();
    const sandbox = {
      fs: {
        getFileDetails: vi
          .fn()
          .mockResolvedValueOnce({ size: MAX_SANDBOX_PAGE_IMAGE_BYTES })
          .mockResolvedValueOnce({ size: MAX_SANDBOX_PAGE_IMAGE_BYTES })
          .mockResolvedValueOnce({ size: MAX_SANDBOX_PAGE_IMAGE_BYTES })
          .mockResolvedValueOnce({ size: MAX_SANDBOX_PAGE_IMAGE_BYTES })
          .mockResolvedValueOnce({ size: 1 }),
        downloadFile,
      },
    };

    await expect(
      downloadSandboxPageImages(sandbox as never, [
        '/tmp/a.png',
        '/tmp/b.png',
        '/tmp/c.png',
        '/tmp/d.png',
        '/tmp/e.png',
      ]),
    ).rejects.toThrow(/aggregate bytes/);
    expect(downloadFile).not.toHaveBeenCalled();
  });
});

describe('extractPdfInDaytonaSandbox', () => {
  beforeEach(() => {
    fakes.create.mockReset();
    fakes.delete.mockReset();
    fakes.uploadFile.mockReset();
    fakes.downloadFile.mockReset();
    fakes.getFileDetails.mockReset();
    fakes.executeCommand.mockReset();

    const sandbox = {
      id: 'sbx_test',
      delete: fakes.delete.mockResolvedValue(undefined),
      fs: {
        uploadFile: fakes.uploadFile.mockResolvedValue(undefined),
        downloadFile: fakes.downloadFile,
        getFileDetails: fakes.getFileDetails.mockResolvedValue({ size: 4 }),
      },
      process: {
        executeCommand: fakes.executeCommand,
      },
    };
    fakes.create.mockResolvedValue(sandbox);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('creates sandboxes with networkBlockAll and omits incomplete pageImages', async () => {
    fakes.executeCommand
      .mockResolvedValueOnce({ exitCode: 0, result: 'ok' }) // mkdir
      .mockResolvedValueOnce({
        exitCode: 0,
        result: JSON.stringify({
          ok: true,
          method: 'render',
          text: '',
          pageCount: 2,
          sparse: true,
          pageImagePaths: ['/tmp/timeline-extract/pages/page-0001.png', '/tmp/p2.png'],
          error: null,
        }),
      });
    fakes.downloadFile
      .mockResolvedValueOnce(Buffer.from('png1'))
      .mockRejectedValueOnce(new Error('transfer failed'));

    const result = await extractPdfInDaytonaSandbox(Buffer.from('%PDF'));

    expect(fakes.create).toHaveBeenCalledWith(
      expect.objectContaining({ networkBlockAll: true, ephemeral: true }),
      expect.anything(),
    );
    const createArg = fakes.create.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(createArg).not.toHaveProperty('envVars');
    expect(createArg).not.toHaveProperty('secrets');

    expect(result.sparse).toBe(true);
    expect(result.pageImages).toEqual([]);
    expect(fakes.delete).toHaveBeenCalled();
  });

  it('reactivates an inactive snapshot and retries sandbox creation once', async () => {
    const sandbox = (await fakes.create()) as unknown;
    fakes.create
      .mockReset()
      .mockRejectedValueOnce(new Error('Snapshot timeline-document-extract-testpin is inactive'))
      .mockResolvedValueOnce(sandbox);
    fakes.snapshotGet
      .mockResolvedValueOnce({ name: 'timeline-document-extract-testpin', state: 'inactive' })
      .mockResolvedValueOnce({ name: 'timeline-document-extract-testpin', state: 'active' });
    fakes.snapshotActivate.mockResolvedValue({});
    fakes.executeCommand
      .mockResolvedValueOnce({ exitCode: 0, result: 'ok' })
      .mockResolvedValueOnce({
        exitCode: 0,
        result: JSON.stringify({
          ok: true,
          method: 'text',
          text: 'hello',
          pageCount: 1,
          sparse: false,
          pageImagePaths: [],
          error: null,
        }),
      });

    const result = await extractPdfInDaytonaSandbox(Buffer.from('%PDF'));

    expect(fakes.snapshotActivate).toHaveBeenCalledTimes(1);
    expect(fakes.create).toHaveBeenCalledTimes(2);
    expect(result.text).toBe('hello');
  });

  it('lets concurrent jobs share one reactivation of an inactive snapshot', async () => {
    const sandbox = (await fakes.create()) as unknown;
    const inactive = new Error('Snapshot timeline-document-extract-testpin is inactive');
    fakes.create
      .mockReset()
      .mockRejectedValueOnce(inactive)
      .mockRejectedValueOnce(inactive)
      .mockResolvedValue(sandbox);
    fakes.snapshotGet
      .mockReset()
      .mockResolvedValueOnce({ name: 'timeline-document-extract-testpin', state: 'inactive' })
      .mockResolvedValue({ name: 'timeline-document-extract-testpin', state: 'active' });
    fakes.snapshotActivate.mockReset().mockResolvedValue({});
    const okResult = {
      exitCode: 0,
      result: JSON.stringify({
        ok: true,
        method: 'text',
        text: 'hello',
        pageCount: 1,
        sparse: false,
        pageImagePaths: [],
        error: null,
      }),
    };
    fakes.executeCommand.mockImplementation((command: string) =>
      Promise.resolve(command.startsWith('mkdir') ? { exitCode: 0, result: 'ok' } : okResult),
    );

    const results = await Promise.all([
      extractPdfInDaytonaSandbox(Buffer.from('%PDF')),
      extractPdfInDaytonaSandbox(Buffer.from('%PDF')),
    ]);

    expect(results.map((result) => result.text)).toEqual(['hello', 'hello']);
    expect(fakes.snapshotActivate).toHaveBeenCalledTimes(1);
    expect(fakes.create).toHaveBeenCalledTimes(4);
  });

  it('throws when the extract command exits non-zero without JSON', async () => {
    fakes.executeCommand
      .mockResolvedValueOnce({ exitCode: 0, result: 'ok' })
      .mockResolvedValueOnce({ exitCode: 2, result: 'python: fatal segfault' });

    await expect(extractPdfInDaytonaSandbox(Buffer.from('%PDF'))).rejects.toThrow(
      /exited 2 without usable JSON/,
    );
  });
});
