import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Daytona, DaytonaNotFoundError, Image } from '@daytonaio/sdk';
import { childLogger, getEnv } from '@timeline/shared';

const log = childLogger('worker:document-ingestion:snapshot');

interface DocumentExtractSnapshotRecipe {
  pythonVersion: NonNullable<Parameters<typeof Image.debianSlim>[0]>;
  requirementsFile: string;
  workdir: string;
  files: readonly { localPath: string; remotePath: string }[];
  commands: readonly string[];
  resources: { cpu: number; memory: number; disk: number };
}

export const DOCUMENT_EXTRACT_SNAPSHOT_RECIPE: DocumentExtractSnapshotRecipe = {
  pythonVersion: '3.12',
  requirementsFile: 'requirements.txt',
  workdir: '/opt/timeline',
  files: [{ localPath: 'extract_anydoc.py', remotePath: '/opt/timeline/extract_anydoc.py' }],
  commands: ['chmod +x /opt/timeline/extract_anydoc.py'],
  resources: { cpu: 1, memory: 2, disk: 3 },
};

export const DOCUMENT_EXTRACT_SNAPSHOT_PREFIX = 'timeline-document-extract';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Sandbox sources shipped next to the worker package (src/ or dist/). */
function defaultDocumentExtractSandboxDir(): string {
  return join(HERE, '..', '..', 'document-extract-sandbox');
}

function shouldHashSandboxFile(relativePath: string): boolean {
  const normalized = relativePath.split('\\').join('/');
  if (normalized.startsWith('.')) return false;
  if (normalized.endsWith('.md')) return false;
  return true;
}

async function listHashableSandboxFiles(sandboxDir: string): Promise<string[]> {
  const out: string[] = [];

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const rel = relative(sandboxDir, abs);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue;
        await walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!shouldHashSandboxFile(rel)) continue;
      out.push(abs);
    }
  }

  const root = await stat(sandboxDir);
  if (!root.isDirectory()) {
    throw new Error(`document-extract sandbox dir is not a directory: ${sandboxDir}`);
  }
  await walk(sandboxDir);
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

/** Snapshot identity includes both sandbox bytes and the recipe that runs them. */
export async function hashDocumentExtractSandbox(
  sandboxDir: string = defaultDocumentExtractSandboxDir(),
  recipe: DocumentExtractSnapshotRecipe = DOCUMENT_EXTRACT_SNAPSHOT_RECIPE,
): Promise<string> {
  const hash = createHash('sha256');
  hash.update(JSON.stringify(recipe));
  hash.update('\0');
  const files = await listHashableSandboxFiles(sandboxDir);
  if (files.length === 0) {
    throw new Error(`document-extract sandbox dir has no hashable files: ${sandboxDir}`);
  }
  for (const abs of files) {
    const rel = relative(sandboxDir, abs).split('\\').join('/');
    hash.update(rel);
    hash.update('\0');
    hash.update(await readFile(abs));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

export function documentExtractSnapshotName(contentHash: string): string {
  return `${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-${contentHash}`;
}

/**
 * Resolve the Daytona snapshot name.
 *
 * - Explicit `DAYTONA_SNAPSHOT` (when not `auto` / `content-hash`) wins.
 * - Otherwise pin to `timeline-document-extract-<contentHash>` so deploys
 *   stay in lockstep with the sandbox directory in this commit.
 */
export async function resolveDocumentExtractSnapshotName(
  explicit: string | undefined,
  sandboxDir: string = defaultDocumentExtractSandboxDir(),
): Promise<string> {
  const trimmed = explicit?.trim();
  if (trimmed && trimmed !== 'auto' && trimmed !== 'content-hash') {
    return trimmed;
  }
  return documentExtractSnapshotName(await hashDocumentExtractSandbox(sandboxDir));
}

/** Image definition baked into the Daytona snapshot (must match sandbox scripts). */
function buildDocumentExtractSnapshotImage(
  sandboxDir: string = defaultDocumentExtractSandboxDir(),
): Image {
  const recipe = DOCUMENT_EXTRACT_SNAPSHOT_RECIPE;
  let image = Image.debianSlim(recipe.pythonVersion)
    .pipInstallFromRequirements(join(sandboxDir, recipe.requirementsFile))
    .workdir(recipe.workdir);
  for (const file of recipe.files) {
    image = image.addLocalFile(join(sandboxDir, file.localPath), file.remotePath);
  }
  return image.runCommands(...recipe.commands);
}

type DaytonaSnapshot = Awaited<ReturnType<Daytona['snapshot']['get']>>;

const SNAPSHOT_ACTIVATION_POLL_MS = 2000;
const SNAPSHOT_ACTIVATION_TIMEOUT_MS = 180_000;
const SNAPSHOT_FAILED_STATES = new Set(['error', 'build_failed', 'removing']);

/** Daytona rejects sandbox creation from a snapshot it has deactivated for disuse. */
export function isInactiveSnapshotError(err: unknown): boolean {
  return err instanceof Error && /snapshot .* is inactive/i.test(err.message);
}

const snapshotActivations = new Map<string, Promise<boolean>>();

/**
 * Daytona deactivates snapshots that go unused for a while, and only an active
 * snapshot can start sandboxes. Reactivate it if needed and wait until it is
 * usable. Resolves true when this call saw the snapshot leave a non-active state.
 *
 * Concurrent callers in one process share a single activation. Callers in other
 * processes may find activation already under way, so every non-active state
 * other than a failure is waited out rather than treated as ready.
 */
export function ensureDocumentExtractSnapshotActive(
  daytona: Daytona,
  snapshot: DaytonaSnapshot | string,
  options?: { pollMs?: number; timeoutMs?: number },
): Promise<boolean> {
  const name = typeof snapshot === 'string' ? snapshot : snapshot.name;
  const inFlight = snapshotActivations.get(name);
  if (inFlight) return inFlight;
  const activation = activateAndWait(daytona, snapshot, name, options).finally(() => {
    snapshotActivations.delete(name);
  });
  snapshotActivations.set(name, activation);
  return activation;
}

async function activateAndWait(
  daytona: Daytona,
  snapshot: DaytonaSnapshot | string,
  name: string,
  options?: { pollMs?: number; timeoutMs?: number },
): Promise<boolean> {
  let current = typeof snapshot === 'string' ? await daytona.snapshot.get(name) : snapshot;
  if (current.state === 'active') return false;

  if (current.state === 'inactive') {
    log.warn({ snapshot: name }, 'reactivating inactive document-extract snapshot');
    try {
      await daytona.snapshot.activate(current);
    } catch (err: unknown) {
      // Another process may have activated it first; only fail if it is still inactive.
      current = await daytona.snapshot.get(name);
      if (current.state === 'inactive') throw err;
    }
  }

  const pollMs = options?.pollMs ?? SNAPSHOT_ACTIVATION_POLL_MS;
  const deadline = Date.now() + (options?.timeoutMs ?? SNAPSHOT_ACTIVATION_TIMEOUT_MS);
  for (;;) {
    const fresh = await daytona.snapshot.get(name);
    if (fresh.state === 'active') {
      log.info({ snapshot: name }, 'document-extract snapshot active');
      return true;
    }
    if (SNAPSHOT_FAILED_STATES.has(fresh.state)) {
      throw new Error(`Daytona snapshot "${name}" entered state ${fresh.state} during activation`);
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `timed out waiting for Daytona snapshot "${name}" to activate (state ${fresh.state})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

export interface EnsureDocumentExtractSnapshotResult {
  name: string;
  created: boolean;
  contentHash: string;
}

export interface PruneDocumentExtractSnapshotsResult {
  currentName: string;
  kept: string[];
  deleted: string[];
  skippedInUse: string[];
}

export interface DocumentExtractSnapshotDaytonaConfig {
  apiKey: string;
  apiUrl?: string;
  target?: string;
}

/** Build a Daytona client without requiring full app `getEnv()` (CLI / CI). */
export function createDocumentExtractSnapshotDaytona(
  config: DocumentExtractSnapshotDaytonaConfig,
): Daytona {
  const apiKey = config.apiKey.trim();
  if (!apiKey) {
    throw new Error('DAYTONA_API_KEY is required to manage document-extract snapshots');
  }
  const apiUrl = config.apiUrl?.trim();
  const target = config.target?.trim();
  return new Daytona({
    apiKey,
    apiUrl: apiUrl && apiUrl.length > 0 ? apiUrl : 'https://app.daytona.io/api',
    target: target && target.length > 0 ? target : 'us',
  });
}

function createDaytonaFromAppEnv(): Daytona {
  const env = getEnv();
  if (!env.DAYTONA_API_KEY) {
    throw new Error('DAYTONA_API_KEY is required to manage document-extract snapshots');
  }
  return createDocumentExtractSnapshotDaytona({
    apiKey: env.DAYTONA_API_KEY,
    apiUrl: env.DAYTONA_API_URL,
    target: env.DAYTONA_TARGET,
  });
}

async function waitUntilSnapshotGone(daytona: Daytona, name: string): Promise<void> {
  for (let i = 0; i < 30; i++) {
    try {
      await daytona.snapshot.get(name);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    } catch (err: unknown) {
      if (err instanceof DaytonaNotFoundError) return;
      throw err;
    }
  }
  throw new Error(`timed out waiting for Daytona snapshot "${name}" to disappear after delete`);
}

async function createSnapshot(
  daytona: Daytona,
  name: string,
  sandboxDir: string,
  onLogs?: (chunk: string) => void,
): Promise<void> {
  const image = buildDocumentExtractSnapshotImage(sandboxDir);
  await daytona.snapshot.create(
    {
      name,
      image,
      resources: { ...DOCUMENT_EXTRACT_SNAPSHOT_RECIPE.resources },
    },
    onLogs ? { onLogs } : undefined,
  );
}

/**
 * Ensure the content-hashed (or explicit) snapshot exists.
 * Does not rebuild when the named snapshot is already present.
 */
export async function ensureDocumentExtractSnapshot(options?: {
  /** Same semantics as DAYTONA_SNAPSHOT (`auto` / unset → content hash). */
  explicitName?: string;
  sandboxDir?: string;
  force?: boolean;
  onLogs?: (chunk: string) => void;
  daytona?: Daytona;
  /**
   * Log instead of throwing when an existing snapshot cannot be reactivated.
   * The extract service sets this so it still starts (sandbox creation retries
   * activation per job); publish scripts leave it off so a failure is visible.
   */
  tolerateActivationFailure?: boolean;
}): Promise<EnsureDocumentExtractSnapshotResult> {
  const sandboxDir = options?.sandboxDir ?? defaultDocumentExtractSandboxDir();
  const contentHash = await hashDocumentExtractSandbox(sandboxDir);
  const snapshotName = await resolveDocumentExtractSnapshotName(options?.explicitName, sandboxDir);
  const daytona = options?.daytona ?? createDaytonaFromAppEnv();
  const force = options?.force === true;
  let existing: Awaited<ReturnType<Daytona['snapshot']['get']>> | null = null;

  try {
    existing = await daytona.snapshot.get(snapshotName);
  } catch (err: unknown) {
    if (!(err instanceof DaytonaNotFoundError)) throw err;
  }

  if (!force && existing) {
    log.info({ snapshot: snapshotName, contentHash }, 'document-extract snapshot already present');
    try {
      await ensureDocumentExtractSnapshotActive(daytona, existing);
    } catch (err: unknown) {
      if (!options?.tolerateActivationFailure) throw err;
      log.warn(
        { err: err instanceof Error ? err.message : String(err), snapshot: snapshotName },
        'document-extract snapshot activation failed at startup; extract jobs will retry it',
      );
    }
    return { name: snapshotName, created: false, contentHash };
  }

  if (force && existing) {
    log.info(
      { snapshot: snapshotName },
      'deleting existing document-extract snapshot before force create',
    );
    await daytona.snapshot.delete(existing);
    await waitUntilSnapshotGone(daytona, snapshotName);
  }

  log.info(
    { snapshot: snapshotName, contentHash, force },
    'creating document-extract Daytona snapshot',
  );
  try {
    await createSnapshot(daytona, snapshotName, sandboxDir, options?.onLogs);
  } catch (err: unknown) {
    // Concurrent ensure (multi-replica first boot): treat "already exists" as success.
    try {
      await daytona.snapshot.get(snapshotName);
      log.info(
        { snapshot: snapshotName, contentHash },
        'document-extract snapshot appeared during create race',
      );
      return { name: snapshotName, created: false, contentHash };
    } catch {
      throw err;
    }
  }

  return { name: snapshotName, created: true, contentHash };
}

/** Delete old content-hashed snapshots while preserving deployed hashes and a rollback window. */
export async function pruneDocumentExtractSnapshots(options: {
  currentName: string;
  deployedSnapshotNames: string[];
  retain: number;
  daytona: Daytona;
}): Promise<PruneDocumentExtractSnapshotsResult> {
  const { currentName, deployedSnapshotNames, retain, daytona } = options;
  const hashedNamePattern = new RegExp(`^${DOCUMENT_EXTRACT_SNAPSHOT_PREFIX}-[a-f0-9]{12}$`);
  if (!hashedNamePattern.test(currentName)) {
    throw new Error(`refusing to prune with non-hashed current snapshot: ${currentName}`);
  }
  if (deployedSnapshotNames.length === 0) {
    throw new Error('at least one deployed snapshot is required before pruning');
  }
  const invalidDeployedName = deployedSnapshotNames.find((name) => !hashedNamePattern.test(name));
  if (invalidDeployedName) {
    throw new Error(`refusing to prune with non-hashed deployed snapshot: ${invalidDeployedName}`);
  }
  if (!Number.isInteger(retain) || retain < 1) {
    throw new Error('snapshot retention must be a positive integer');
  }

  const snapshots: Awaited<ReturnType<Daytona['snapshot']['list']>>['items'] = [];
  let pageNumber = 1;
  let totalPages: number;
  do {
    const page = await daytona.snapshot.list({ page: pageNumber, limit: 100 });
    snapshots.push(...page.items);
    totalPages = page.totalPages;
    pageNumber += 1;
  } while (pageNumber <= totalPages);

  const hashedSnapshots = snapshots
    .filter((snapshot) => hashedNamePattern.test(snapshot.name))
    .sort((a, b) => {
      const createdDelta = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      return createdDelta || a.name.localeCompare(b.name);
    });
  if (!hashedSnapshots.some((snapshot) => snapshot.name === currentName)) {
    throw new Error(`current snapshot was not returned by Daytona: ${currentName}`);
  }
  const availableNames = new Set(hashedSnapshots.map((snapshot) => snapshot.name));
  const missingDeployedName = deployedSnapshotNames.find((name) => !availableNames.has(name));
  if (missingDeployedName) {
    throw new Error(`deployed snapshot was not returned by Daytona: ${missingDeployedName}`);
  }
  const protectedNames = new Set([currentName]);
  for (const snapshot of hashedSnapshots) {
    if (protectedNames.size >= retain) break;
    protectedNames.add(snapshot.name);
  }
  for (const deployedName of deployedSnapshotNames) protectedNames.add(deployedName);

  const deleted: string[] = [];
  const skippedInUse: string[] = [];
  for (const snapshot of hashedSnapshots) {
    if (protectedNames.has(snapshot.name)) continue;
    let inUse = false;
    for await (const _sandbox of daytona.list({ snapshots: [snapshot.name] })) {
      inUse = true;
      break;
    }
    if (inUse) {
      skippedInUse.push(snapshot.name);
      continue;
    }
    await daytona.snapshot.delete(snapshot);
    deleted.push(snapshot.name);
  }

  return {
    currentName,
    kept: hashedSnapshots
      .filter((snapshot) => protectedNames.has(snapshot.name))
      .map((snapshot) => snapshot.name),
    deleted,
    skippedInUse,
  };
}
