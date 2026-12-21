import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DaytonaNotFoundError } from '@daytonaio/sdk';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import {
  DOCUMENT_EXTRACT_SNAPSHOT_RECIPE,
  DOCUMENT_EXTRACT_SNAPSHOT_PREFIX,
  documentExtractSnapshotName,
  ensureDocumentExtractSnapshot,
  ensureDocumentExtractSnapshotActive,
  hashDocumentExtractSandbox,
  pruneDocumentExtractSnapshots,
  resolveDocumentExtractSnapshotName,
} from '#src/document-ingestion/document-extract-snapshot.js';
async function writeSandbox(dir: string, files: Record<string, string>): Promise<void> {
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(dir, rel);
    await mkdir(join(abs, '..'), { recursive: true });
    await writeFile(abs, body);
  }
}

describe('document-extract snapshot naming', () => {
  it('hashes sandbox inputs stably and ignores markdown', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doc-extract-snap-'));
    await writeSandbox(dir, {
      'requirements.txt': 'firecrawl-anydoc==0.1.6\n',
      'extract_anydoc.py': 'print("anydoc")\n',
      'README.md': 'docs only\n',
    });

    const first = await hashDocumentExtractSandbox(dir);
    const second = await hashDocumentExtractSandbox(dir);
    expect(first).toMatch(/^[a-f0-9]{12}$/);
    expect(second).toBe(first);

    await writeFile(join(dir, 'README.md'), 'docs changed\n');
    expect(await hashDocumentExtractSandbox(dir)).toBe(first);

    await writeFile(join(dir, 'requirements.txt'), 'firecrawl-anydoc==0.1.7\n');
    expect(await hashDocumentExtractSandbox(dir)).not.toBe(first);
  });

  it('changes snapshot identity when image inputs or resource requirements change', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doc-extract-snap-'));
    await writeSandbox(dir, { 'requirements.txt': 'x\n', 'extract_anydoc.py': 'x\n' });
    const recipe = DOCUMENT_EXTRACT_SNAPSHOT_RECIPE;
    const original = await hashDocumentExtractSandbox(dir);
    for (const changed of [
      { ...recipe, pythonVersion: '3.13' as const },
      { ...recipe, requirementsFile: 'other-requirements.txt' },
      { ...recipe, workdir: '/different' },
      { ...recipe, files: [{ localPath: 'extract_anydoc.py', remotePath: '/different.py' }] },
      { ...recipe, commands: ['chmod 755 /opt/timeline/extract_anydoc.py'] },
      { ...recipe, resources: { ...recipe.resources, memory: 4 } },
    ]) {
      expect(await hashDocumentExtractSandbox(dir, changed)).not.toBe(original);
    }
  });

  it('resolves explicit pins and auto/content-hash to hashed names', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doc-extract-snap-'));
    await writeSandbox(dir, {
      'requirements.txt': 'x\n',
      'extract_anydoc.py': 'x\n',
    });
    const hash = await hashDocumentExtractSandbox(dir);
    const expected = documentExtractSnapshotName(hash);

    expect(await resolveDocumentExtractSnapshotName('my-pin', dir)).toBe('my-pin');
    expect(await resolveDocumentExtractSnapshotName(undefined, dir)).toBe(expected);
    expect(await resolveDocumentExtractSnapshotName('auto', dir)).toBe(expected);
    expect(await resolveDocumentExtractSnapshotName('content-hash', dir)).toBe(expected);
  });
});

describe('ensureDocumentExtractSnapshot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns created=false when the snapshot already exists', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doc-extract-snap-'));
    await writeSandbox(dir, {
      'requirements.txt': 'x\n',
      'extract_anydoc.py': 'x\n',
    });
    const get = vi.fn().mockResolvedValue({ name: 'exists', state: 'active' });
    const create = vi.fn();
    const deleteFn = vi.fn();
    const daytona = {
      snapshot: { get, create, delete: deleteFn },
    };

    const result = await ensureDocumentExtractSnapshot({
      sandboxDir: dir,
      daytona: daytona as never,
    });

    expect(result.created).toBe(false);
    expect(result.name).toBe(documentExtractSnapshotName(result.contentHash));
    expect(create).not.toHaveBeenCalled();
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it('reactivates an existing inactive snapshot before reporting it ready', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doc-extract-snap-'));
    await writeSandbox(dir, {
      'requirements.txt': 'x\n',
      'extract_anydoc.py': 'x\n',
    });
    const get = vi
      .fn()
      .mockResolvedValueOnce({ name: 'snap', state: 'inactive' })
      .mockResolvedValueOnce({ name: 'snap', state: 'pending' })
      .mockResolvedValueOnce({ name: 'snap', state: 'active' });
    const activate = vi.fn().mockResolvedValue({ name: 'snap', state: 'pending' });
    const create = vi.fn();
    const daytona = { snapshot: { get, create, activate, delete: vi.fn() } };
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
      fn();
      return 0;
    }) as never);

    const result = await ensureDocumentExtractSnapshot({
      sandboxDir: dir,
      daytona: daytona as never,
    });

    expect(result.created).toBe(false);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(3);
    expect(create).not.toHaveBeenCalled();
  });

  it('fails when a reactivated snapshot ends in an error state', async () => {
    const get = vi.fn().mockResolvedValue({ name: 'snap', state: 'error' });
    const activate = vi.fn().mockResolvedValue({});
    const daytona = { snapshot: { get, activate } };

    await expect(
      ensureDocumentExtractSnapshotActive(
        daytona as never,
        { name: 'snap', state: 'inactive' } as never,
      ),
    ).rejects.toThrow('entered state error');
  });

  it('tolerates a failed activation only when asked to', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doc-extract-snap-'));
    await writeSandbox(dir, {
      'requirements.txt': 'x\n',
      'extract_anydoc.py': 'x\n',
    });
    const get = vi.fn().mockResolvedValue({ name: 'snap', state: 'inactive' });
    const activate = vi.fn().mockRejectedValue(new Error('forbidden'));
    const create = vi.fn();
    const daytona = { snapshot: { get, create, activate, delete: vi.fn() } };

    const result = await ensureDocumentExtractSnapshot({
      sandboxDir: dir,
      daytona: daytona as never,
      tolerateActivationFailure: true,
    });

    expect(result.created).toBe(false);
    expect(create).not.toHaveBeenCalled();
    await expect(
      ensureDocumentExtractSnapshot({ sandboxDir: dir, daytona: daytona as never }),
    ).rejects.toThrow('forbidden');
  });

  it('shares one activation between concurrent callers', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({ name: 'snap', state: 'inactive' })
      .mockResolvedValueOnce({ name: 'snap', state: 'active' });
    const activate = vi.fn().mockResolvedValue({});
    const daytona = { snapshot: { get, activate } };

    const results = await Promise.all([
      ensureDocumentExtractSnapshotActive(daytona as never, 'snap', { pollMs: 0 }),
      ensureDocumentExtractSnapshotActive(daytona as never, 'snap', { pollMs: 0 }),
    ]);

    expect(results).toEqual([true, true]);
    expect(activate).toHaveBeenCalledTimes(1);
  });

  it('waits out an activation another process already started', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({ name: 'snap', state: 'pending' })
      .mockResolvedValueOnce({ name: 'snap', state: 'pulling' })
      .mockResolvedValueOnce({ name: 'snap', state: 'active' });
    const activate = vi.fn();
    const daytona = { snapshot: { get, activate } };

    const result = await ensureDocumentExtractSnapshotActive(daytona as never, 'snap', {
      pollMs: 0,
    });

    expect(result).toBe(true);
    expect(activate).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('keeps waiting when activate is rejected because another process got there first', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({ name: 'snap', state: 'pending' })
      .mockResolvedValueOnce({ name: 'snap', state: 'active' });
    const activate = vi.fn().mockRejectedValue(new Error('snapshot is not inactive'));
    const daytona = { snapshot: { get, activate } };

    const result = await ensureDocumentExtractSnapshotActive(
      daytona as never,
      { name: 'snap', state: 'inactive' } as never,
      { pollMs: 0 },
    );

    expect(result).toBe(true);
  });

  it('rethrows an activate failure while the snapshot is still inactive', async () => {
    const get = vi.fn().mockResolvedValue({ name: 'snap', state: 'inactive' });
    const activate = vi.fn().mockRejectedValue(new Error('quota exceeded'));
    const daytona = { snapshot: { get, activate } };

    await expect(
      ensureDocumentExtractSnapshotActive(
        daytona as never,
        { name: 'snap', state: 'inactive' } as never,
        { pollMs: 0 },
      ),
    ).rejects.toThrow('quota exceeded');
  });

  it('creates when missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doc-extract-snap-'));
    await writeSandbox(dir, {
      'requirements.txt': 'x\n',
      'extract_anydoc.py': 'x\n',
    });
    const get = vi
      .fn()
      .mockRejectedValueOnce(new DaytonaNotFoundError('not found', 404))
      .mockResolvedValue({ name: 'new' });
    const create = vi.fn().mockResolvedValue({ name: 'new' });
    const daytona = {
      snapshot: { get, create, delete: vi.fn() },
    };

    const result = await ensureDocumentExtractSnapshot({
      sandboxDir: dir,
      daytona: daytona as never,
    });

    expect(result.created).toBe(true);
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      name: result.name,
      resources: { cpu: 1, memory: 2, disk: 3 },
    });
  });

  it('propagates snapshot lookup failures instead of treating them as missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doc-extract-snap-'));
    await writeSandbox(dir, {
      'requirements.txt': 'x\n',
      'extract_anydoc.py': 'x\n',
    });
    const create = vi.fn();
    const daytona = {
      snapshot: {
        get: vi.fn().mockRejectedValue(new Error('Daytona unavailable')),
        create,
        delete: vi.fn(),
      },
    };

    await expect(
      ensureDocumentExtractSnapshot({ sandboxDir: dir, daytona: daytona as never }),
    ).rejects.toThrow('Daytona unavailable');
    expect(create).not.toHaveBeenCalled();
  });

  it('propagates force-delete failures and does not report a rebuild', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doc-extract-snap-'));
    await writeSandbox(dir, {
      'requirements.txt': 'x\n',
      'extract_anydoc.py': 'x\n',
    });
    const create = vi.fn();
    const daytona = {
      snapshot: {
        get: vi.fn().mockResolvedValue({ name: 'exists' }),
        create,
        delete: vi.fn().mockRejectedValue(new Error('delete failed')),
      },
    };

    await expect(
      ensureDocumentExtractSnapshot({ force: true, sandboxDir: dir, daytona: daytona as never }),
    ).rejects.toThrow('delete failed');
    expect(create).not.toHaveBeenCalled();
  });

  it('force-rebuilds after the deleted snapshot returns not found', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'doc-extract-snap-'));
    await writeSandbox(dir, {
      'requirements.txt': 'x\n',
      'extract_anydoc.py': 'x\n',
    });
    const create = vi.fn().mockResolvedValue({ name: 'new' });
    const get = vi
      .fn()
      .mockResolvedValueOnce({ name: 'exists' })
      .mockRejectedValueOnce(new DaytonaNotFoundError('not found', 404));
    const daytona = {
      snapshot: { get, create, delete: vi.fn().mockResolvedValue(undefined) },
    };

    const result = await ensureDocumentExtractSnapshot({
      force: true,
      sandboxDir: dir,
      daytona: daytona as never,
    });

    expect(result.created).toBe(true);
    expect(create).toHaveBeenCalledOnce();
  });
});

describe('pruneDocumentExtractSnapshots', () => {
  it('keeps the current and two newest hashed snapshots, deleting only unused older hashes', async () => {
    const currentName = `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-aaaaaaaaaaaa`;
    const snapshots = [
      { name: `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-bbbbbbbbbbbb`, createdAt: '2026-08-04' },
      { name: `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-cccccccccccc`, createdAt: '2026-08-03' },
      { name: currentName, createdAt: '2026-08-02' },
      { name: `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-dddddddddddd`, createdAt: '2026-08-01' },
      { name: `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-eeeeeeeeeeee`, createdAt: '2026-07-31' },
      { name: DOCUMENT_EXTRACT_SNAPSHOT_PREFIX, createdAt: '2026-07-30' },
      { name: 'cedarai-sandbox-v4', createdAt: '2026-07-29' },
    ];
    const deleteFn = vi.fn();
    const listSandboxes = vi.fn().mockImplementation(async function* (query: {
      snapshots: string[];
    }) {
      await Promise.resolve();
      if (query.snapshots[0]?.endsWith('eeeeeeeeeeee')) yield { id: 'sandbox-in-use' };
    });
    const daytona = {
      snapshot: {
        list: vi.fn().mockResolvedValue({ items: snapshots, page: 1, totalPages: 1 }),
        delete: deleteFn,
      },
      list: listSandboxes,
    };

    const result = await pruneDocumentExtractSnapshots({
      currentName,
      deployedSnapshotNames: [currentName],
      retain: 3,
      daytona: daytona as never,
    });

    expect(result).toEqual({
      currentName,
      kept: [
        `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-bbbbbbbbbbbb`,
        `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-cccccccccccc`,
        currentName,
      ],
      deleted: [`${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-dddddddddddd`],
      skippedInUse: [`${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-eeeeeeeeeeee`],
    });
    expect(deleteFn).toHaveBeenCalledOnce();
    expect(deleteFn).toHaveBeenCalledWith(snapshots[3]);
    expect(listSandboxes).toHaveBeenCalledTimes(2);
  });

  it('fails closed when the current snapshot is absent', async () => {
    const deleteFn = vi.fn();
    const daytona = {
      snapshot: {
        list: vi.fn().mockResolvedValue({
          items: [
            {
              name: `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-bbbbbbbbbbbb`,
              createdAt: '2026-08-04',
            },
          ],
          page: 1,
          totalPages: 1,
        }),
        delete: deleteFn,
      },
      list: vi.fn(),
    };

    await expect(
      pruneDocumentExtractSnapshots({
        currentName: `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-aaaaaaaaaaaa`,
        deployedSnapshotNames: [`${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-aaaaaaaaaaaa`],
        retain: 3,
        daytona: daytona as never,
      }),
    ).rejects.toThrow('current snapshot was not returned by Daytona');
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it('fails closed without a deployed snapshot inventory', async () => {
    const deleteFn = vi.fn();
    const daytona = {
      snapshot: { list: vi.fn(), delete: deleteFn },
      list: vi.fn(),
    };

    await expect(
      pruneDocumentExtractSnapshots({
        currentName: `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-aaaaaaaaaaaa`,
        deployedSnapshotNames: [],
        retain: 3,
        daytona: daytona as never,
      }),
    ).rejects.toThrow('at least one deployed snapshot is required');
    expect(daytona.snapshot.list).not.toHaveBeenCalled();
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it('fails closed when a declared deployed snapshot is absent', async () => {
    const currentName = `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-aaaaaaaaaaaa`;
    const missingName = `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-bbbbbbbbbbbb`;
    const deleteFn = vi.fn();
    const daytona = {
      snapshot: {
        list: vi.fn().mockResolvedValue({
          items: [{ name: currentName, createdAt: '2026-08-05' }],
          page: 1,
          totalPages: 1,
        }),
        delete: deleteFn,
      },
      list: vi.fn(),
    };

    await expect(
      pruneDocumentExtractSnapshots({
        currentName,
        deployedSnapshotNames: [missingName],
        retain: 3,
        daytona: daytona as never,
      }),
    ).rejects.toThrow(`deployed snapshot was not returned by Daytona: ${missingName}`);
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it('preserves every deployed snapshot even when it is older than the rollback window', async () => {
    const currentName = `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-aaaaaaaaaaaa`;
    const deployedName = `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-dddddddddddd`;
    const staleName = `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-eeeeeeeeeeee`;
    const snapshots = [
      { name: currentName, createdAt: '2026-08-05' },
      { name: `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-bbbbbbbbbbbb`, createdAt: '2026-08-04' },
      { name: `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-cccccccccccc`, createdAt: '2026-08-03' },
      { name: deployedName, createdAt: '2026-08-02' },
      { name: staleName, createdAt: '2026-08-01' },
    ];
    const deleteFn = vi.fn();
    const daytona = {
      snapshot: {
        list: vi.fn().mockResolvedValue({ items: snapshots, page: 1, totalPages: 1 }),
        delete: deleteFn,
      },
      list: vi.fn().mockImplementation(async function* () {
        await Promise.resolve();
      }),
    };

    const result = await pruneDocumentExtractSnapshots({
      currentName,
      deployedSnapshotNames: [deployedName],
      retain: 3,
      daytona: daytona as never,
    });

    expect(result.kept).toContain(deployedName);
    expect(result.deleted).toEqual([staleName]);
    expect(deleteFn).toHaveBeenCalledOnce();
    expect(deleteFn).toHaveBeenCalledWith(snapshots[4]);
  });
});
