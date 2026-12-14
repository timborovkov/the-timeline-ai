import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';

import { resetEnvForTests } from '#src/env.js';
import { TIMELINE_MODELS } from '#src/llm/models.js';
import {
  createQdrantClient,
  getQdrantClient,
  resetQdrantClientCacheForTests,
  type QdrantPayload,
} from '#src/qdrant/client.js';
import {
  withQdrantOperation,
  QdrantUnavailableError,
  type QdrantOperationContext,
} from '#src/qdrant/operation.js';
import { createMemoryQdrant } from '#src/test/qdrant-memory.js';

function fetchUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

const ENV_BACKUP = { ...process.env };

interface CapturedCall {
  url: string;
  method: string;
  body: unknown;
}

function makeFetcher(
  initial: {
    collectionExists?: boolean;
    vectorSize?: number;
    teamIndexExists?: boolean;
    teamIndexIsTenant?: boolean;
  } = {},
): {
  fetcher: (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>;
  calls: CapturedCall[];
  setSearchResult: (hits: { id: string; score: number; payload: QdrantPayload }[]) => void;
  setStoredVectorResult: (
    points: { id: string; vector: number[]; payload: QdrantPayload }[],
  ) => void;
} {
  const calls: CapturedCall[] = [];
  let collectionExists = initial.collectionExists ?? false;
  let teamIndexExists = initial.teamIndexExists ?? collectionExists;
  let teamIndexIsTenant = initial.teamIndexIsTenant ?? teamIndexExists;
  const collectionVectorSize = initial.vectorSize ?? TIMELINE_MODELS.embedding.embeddingDimensions;
  let searchResult: { id: string; score: number; payload: QdrantPayload }[] = [];
  let storedVectorResult: { id: string; vector: number[]; payload: QdrantPayload }[] | null = null;

  const fetcher: (
    ...args: Parameters<typeof globalThis.fetch>
  ) => ReturnType<typeof globalThis.fetch> = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    calls.push({ url, method, body });

    if (method === 'GET' && url.endsWith('/memory')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            result: {
              total: { ram_bytes: 1000 },
              vectors: { ram_bytes: 800 },
              payload: { ram_bytes: 200 },
            },
          }),
          { status: 200 },
        ),
      );
    }
    // GET /collections/<name>
    if (method === 'GET' && url.includes('/collections/')) {
      if (collectionExists) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              result: {
                status: 'green',
                config: { params: { vectors: { size: collectionVectorSize, distance: 'Cosine' } } },
                payload_schema: teamIndexExists
                  ? { team_id: { data_type: 'keyword', params: { is_tenant: teamIndexIsTenant } } }
                  : {},
              },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }
    // PUT /collections/<name> — create
    if (method === 'PUT' && /\/collections\/[^/]+$/.exec(url)) {
      collectionExists = true;
      return Promise.resolve(new Response(JSON.stringify({ result: true }), { status: 200 }));
    }
    if (method === 'PATCH' && /\/collections\/[^/]+$/.exec(url)) {
      return Promise.resolve(new Response(JSON.stringify({ result: true }), { status: 200 }));
    }
    // PUT /collections/<name>/index — payload index creation
    if (method === 'PUT' && url.endsWith('/index')) {
      teamIndexExists = true;
      teamIndexIsTenant = true;
      return Promise.resolve(new Response(JSON.stringify({ result: true }), { status: 200 }));
    }
    // PUT /collections/<name>/points — upsert
    if (method === 'PUT' && url.endsWith('/points?wait=true')) {
      return Promise.resolve(
        new Response(JSON.stringify({ result: { operation_id: 1, status: 'acknowledged' } }), {
          status: 200,
        }),
      );
    }
    // POST /collections/<name>/points/search
    if (method === 'POST' && url.endsWith('/points/search')) {
      return Promise.resolve(
        new Response(JSON.stringify({ result: searchResult }), { status: 200 }),
      );
    }
    // POST /collections/<name>/points/delete
    if (method === 'POST' && url.includes('/points/delete')) {
      return Promise.resolve(new Response(JSON.stringify({ result: true }), { status: 200 }));
    }
    if (method === 'POST' && url.endsWith('/points/count')) {
      return Promise.resolve(
        new Response(JSON.stringify({ result: { count: searchResult.length } }), { status: 200 }),
      );
    }
    if (method === 'GET' && url.endsWith('/metrics')) {
      return Promise.resolve(new Response('', { status: 200 }));
    }
    // POST /collections/<name>/points/scroll
    if (method === 'POST' && url.endsWith('/points/scroll')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            result: {
              points: searchResult.map((hit) => ({ id: hit.id, payload: hit.payload })),
              ...(storedVectorResult ? { points: storedVectorResult } : {}),
              next_page_offset: null,
            },
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response('unhandled', { status: 500 }));
  };

  return {
    fetcher,
    calls,
    setSearchResult: (hits) => {
      searchResult = hits;
    },
    setStoredVectorResult: (points) => {
      storedVectorResult = points;
    },
  };
}

beforeEach(() => {
  process.env = {
    ...ENV_BACKUP,
    AUTH_SECRET: 'a'.repeat(32),
    DATABASE_URL: 'postgres://x:y@localhost:5432/x',
    QDRANT_URL: 'http://qdrant.test:6333',
    QDRANT_API_KEY: 'test-key',
    QDRANT_COLLECTION: 'events_test',
  };
  resetEnvForTests();
});

afterEach(() => {
  process.env = { ...ENV_BACKUP };
  resetEnvForTests();
  resetQdrantClientCacheForTests();
});

const samplePayload: QdrantPayload = {
  team_id: 'team-A',
  source_kind: 'raw_event',
  event_id: 'ev-1',
  fact_id: null,
  object_id: null,
  note_id: null,
  change_id: null,
  entity_id: null,
  entity_ids: [],
  occurred_at: '2026-05-20T00:00:00.000Z',
  author_user_id: 'user-1',
  visibility_owner_user_id: 'user-1',
  source: 'web',
  visibility: 'team',
  visibility_user_ids: null,
  embedding_model: 'openai/text-embedding-3-small',
  source_scope: 'event',
  source_id: 'ev-1',
  chunk_index: 0,
  // Phase 9 per-kind doc fields — null on non-doc_chunk points.
  document_id: null,
  document_version_id: null,
  document_chunk_id: null,
  folder_id: null,
  owner_user_id: null,
  updated_at: null,
  // Phase 10 meeting-chunk fields.
  meeting_id: null,
  meeting_chunk_id: null,
  speaker: null,
};

describe('createQdrantClient', () => {
  it('bootstraps the collection on first use (idempotent: skips create if exists)', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: false });
    const client = createQdrantClient({ fetcher, vectorSize: 4 });
    await client.upsertVector('id-1', [0.1, 0.2, 0.3, 0.4], samplePayload);
    expect(
      calls.some((call) => call.method === 'PUT' && call.url.endsWith('/points?wait=true')),
    ).toBe(true);
    const creates = calls.filter(
      (c) => c.method === 'PUT' && c.url.endsWith('/collections/events_test'),
    );
    expect(creates).toHaveLength(1);
    expect(creates[0]?.body).toEqual({
      vectors: { size: 4, distance: 'Cosine', on_disk: true },
      quantization_config: {
        scalar: { type: 'int8', quantile: 0.99, always_ram: true },
      },
      on_disk_payload: true,
    });
    const indexes = calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/index'));
    expect(indexes).toHaveLength(1);
    expect(indexes[0]?.body).toEqual({
      field_name: 'team_id',
      field_schema: { type: 'keyword', on_disk: false, is_tenant: true },
    });

    // Second call must NOT re-create.
    await client.upsertVector('id-2', [0.1, 0.2, 0.3, 0.4], samplePayload);
    const createsAfter = calls.filter(
      (c) => c.method === 'PUT' && c.url.endsWith('/collections/events_test'),
    );
    expect(createsAfter).toHaveLength(1);
    const indexesAfter = calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/index'));
    expect(indexesAfter).toHaveLength(1);
  });

  it('skips collection creation when HEAD returns 200', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true, vectorSize: 4 });
    const client = createQdrantClient({ fetcher, vectorSize: 4 });
    await client.upsertVector('id-1', [0.1, 0.2, 0.3, 0.4], samplePayload);
    const creates = calls.filter(
      (c) => c.method === 'PUT' && c.url.endsWith('/collections/events_test'),
    );
    expect(creates).toHaveLength(0);
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
    const indexes = calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/index'));
    expect(indexes).toHaveLength(0);
  });

  it('repairs a matching existing collection that is missing the team tenant index', async () => {
    const { fetcher, calls } = makeFetcher({
      collectionExists: true,
      vectorSize: 4,
      teamIndexExists: false,
    });
    const client = createQdrantClient({ fetcher, vectorSize: 4 });
    await client.upsertVector('id-1', [0.1, 0.2, 0.3, 0.4], samplePayload);

    const creates = calls.filter(
      (c) => c.method === 'PUT' && c.url.endsWith('/collections/events_test'),
    );
    expect(creates).toHaveLength(0);
    const indexes = calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/index'));
    expect(indexes).toHaveLength(1);
  });

  it('repairs a plain team_id payload index that is not marked as tenant-optimized', async () => {
    const { fetcher, calls } = makeFetcher({
      collectionExists: true,
      vectorSize: 4,
      teamIndexExists: true,
      teamIndexIsTenant: false,
    });
    const client = createQdrantClient({ fetcher, vectorSize: 4 });
    await client.upsertVector('id-1', [0.1, 0.2, 0.3, 0.4], samplePayload);

    const indexes = calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/index'));
    expect(indexes).toHaveLength(1);
    expect(indexes[0]?.body).toEqual({
      field_name: 'team_id',
      field_schema: { type: 'keyword', on_disk: false, is_tenant: true },
    });
  });

  it('rejects an existing collection with the wrong vector dimension', async () => {
    const { fetcher } = makeFetcher({ collectionExists: true, vectorSize: 2560 });
    const client = createQdrantClient({ fetcher, vectorSize: 1536 });
    await expect(client.ensureCollection()).rejects.toThrow(/vector size 2560/);
  });

  it('rejects vectors that disagree with the collection dimension', async () => {
    const { fetcher } = makeFetcher({ collectionExists: true, vectorSize: 4 });
    const client = createQdrantClient({ fetcher, vectorSize: 4 });
    await expect(client.upsertVector('id-1', [0.1, 0.2, 0.3], samplePayload)).rejects.toThrow(
      /vector length/,
    );
  });

  it('deletes all chunk points for a source by payload filter', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });

    await client.deletePointsForSource({
      teamId: 'team-A',
      scope: 'event',
      sourceId: 'ev-1',
      model: 'openai/text-embedding-3-small',
    });

    const del = calls.find((c) => c.url.includes('/points/delete'));
    expect(del?.body).toEqual({
      filter: {
        must: [
          { key: 'team_id', match: { value: 'team-A' } },
          { key: 'embedding_model', match: { value: 'openai/text-embedding-3-small' } },
          { key: 'source_scope', match: { value: 'event' } },
          { key: 'source_id', match: { value: 'ev-1' } },
        ],
      },
    });
  });

  it('asks Qdrant to apply a verified source delete before it confirms the points are gone', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    const source = {
      teamId: 'team-A',
      scope: 'event' as const,
      sourceId: 'ev-1',
      model: 'openai/text-embedding-3-small',
    };

    await client.deletePointsForSource(source);
    await client.deletePointsForSource({ ...source, verifyDeleted: true });

    const deletes = calls.filter((c) => c.url.includes('/points/delete'));
    expect(deletes.map((c) => new URL(c.url).searchParams.get('wait'))).toEqual([null, 'true']);
  });

  it('deletes only stale tail chunks for a source by payload range filter', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });

    await client.deletePointsForSourceFromChunk({
      teamId: 'team-A',
      scope: 'event',
      sourceId: 'ev-1',
      model: 'openai/text-embedding-3-small',
      minChunkIndex: 3,
    });

    const del = calls.find((c) => c.url.includes('/points/delete'));
    expect(del?.body).toEqual({
      filter: {
        must: [
          { key: 'team_id', match: { value: 'team-A' } },
          { key: 'embedding_model', match: { value: 'openai/text-embedding-3-small' } },
          { key: 'source_scope', match: { value: 'event' } },
          { key: 'source_id', match: { value: 'ev-1' } },
          { key: 'chunk_index', range: { gte: 3 } },
        ],
      },
    });
  });

  it('counts distinct source ids instead of raw chunk points', async () => {
    const { fetcher, setSearchResult } = makeFetcher({ collectionExists: true });
    setSearchResult([
      { id: 'p1', score: 1, payload: { ...samplePayload, source_id: 'ev-1', chunk_index: 0 } },
      { id: 'p2', score: 1, payload: { ...samplePayload, source_id: 'ev-1', chunk_index: 1 } },
      { id: 'p3', score: 1, payload: { ...samplePayload, source_id: 'ev-2', chunk_index: 0 } },
    ]);
    const client = createQdrantClient({ fetcher });

    await expect(client.countDistinctSources('team-A', { sourceKind: 'raw_event' })).resolves.toBe(
      2,
    );
  });

  it('counts only the sources indexed for one audience', async () => {
    const memory = createMemoryQdrant(4);
    const client = createQdrantClient({ fetcher: memory.fetcher, vectorSize: 4 });
    const point = (id: string, sourceId: string, visibility: string, chunk = 0) =>
      client.upsertVector(id, [1, 0, 0, 0], {
        ...samplePayload,
        source_kind: 'calendar_event',
        source_scope: 'calendar_event',
        source_id: sourceId,
        chunk_index: chunk,
        visibility,
      } as QdrantPayload);
    await point('00000000-0000-4000-8000-000000000001', 'cal-team', 'team');
    await point('00000000-0000-4000-8000-000000000002', 'cal-private', 'private');
    await point('00000000-0000-4000-8000-000000000003', 'cal-private', 'private', 1);
    await point('00000000-0000-4000-8000-000000000004', 'cal-restricted', 'specific_users');

    await expect(
      client.countDistinctSources('team-A', {
        sourceKind: 'calendar_event',
        visibility: 'private',
      }),
    ).resolves.toBe(1);
    await expect(
      client.countDistinctSources('team-A', { sourceKind: 'calendar_event', visibility: 'team' }),
    ).resolves.toBe(1);
    await expect(
      client.countDistinctSources('team-A', { sourceKind: 'calendar_event' }),
    ).resolves.toBe(3);
    await expect(
      client.listDistinctSourceIds('team-A', {
        sourceKind: 'calendar_event',
        visibility: 'private',
      }),
    ).resolves.toEqual(['cal-private']);
  });

  it('countAllPoints uses an unfiltered exact count', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await expect(client.countAllPoints()).resolves.toBe(0);
    const count = calls.find((c) => c.url.endsWith('/points/count'));
    expect(count?.body).toEqual({ exact: true });
  });

  it('honors an exact searchParams override for recall probes', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0], { searchParams: { exact: true } });
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    expect(search?.body).toMatchObject({ params: { exact: true } });
    expect(
      (search?.body as { params?: { quantization?: unknown } }).params?.quantization,
    ).toBeUndefined();
  });

  it('refuses an unfiltered scroll unless the operator marks team discovery', async () => {
    const { fetcher } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await expect(client.scrollPoints({ limit: 1 })).rejects.toThrow(/team_id filter/);
    await expect(
      client.scrollPoints({
        limit: 1,
        filter: { must: [{ key: 'team_id', match: { value: 'team-A' } }] },
      }),
    ).resolves.toMatchObject({ nextOffset: null });
    await expect(client.scrollPoints({ limit: 1, unfiltered: true })).resolves.toMatchObject({
      nextOffset: null,
    });
  });

  it('patches indexing_threshold and HNSW full_scan_threshold before recall', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher, collection: 'events_test' });
    await client.patchOptimizers({ indexingThreshold: 1, fullScanThreshold: 10 });
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({
      optimizers_config: { indexing_threshold: 1 },
      hnsw_config: { full_scan_threshold: 10 },
    });
    await expect(client.patchOptimizers({ indexingThreshold: 0 })).rejects.toThrow(
      /disables indexing/,
    );
    await expect(
      client.patchOptimizers({ indexingThreshold: 1, fullScanThreshold: 1 }),
    ).rejects.toThrow(/full_scan_threshold must be >= 10/);
  });

  it('reads collection RAM from GET /collections/{name}/memory', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher, collection: 'events_test' });
    await expect(client.collectionMemory()).resolves.toMatchObject({
      result: { total: { ram_bytes: 1000 } },
    });
    expect(calls.some((call) => call.method === 'GET' && call.url.endsWith('/memory'))).toBe(true);
  });

  it('requires a completed, nonempty snapshot before reporting a backup', async () => {
    const { fetcher } = makeFetcher({ collectionExists: true });
    const snapshot = { name: 'events-backup.snapshot', size: 1024 };
    let response: unknown = { result: snapshot };
    const client = createQdrantClient({
      fetcher: async (url, init) => {
        const requestUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
        if (requestUrl.endsWith('/snapshots?wait=true')) {
          expect(init?.method).toBe('POST');
          expect(init?.headers).toMatchObject({ 'api-key': 'test-key' });
          return Response.json(response);
        }
        return fetcher(url, init);
      },
    });
    await expect(client.createSnapshot()).resolves.toEqual(snapshot);
    response = { result: { name: snapshot.name, size: 0 } };
    await expect(client.createSnapshot()).rejects.toThrow(/snapshot/);
    response = { result: true };
    await expect(client.createSnapshot()).rejects.toThrow(/snapshot/);
  });

  it('inspects a legacy migration source without repairing its index', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true, teamIndexExists: false });
    const client = createQdrantClient({ fetcher, requireExisting: true, repairTenantIndex: false });
    await client.collectionInfo();
    await client.scrollPoints({ unfiltered: true });
    expect(calls.every((call) => call.method === 'GET' || call.method === 'POST')).toBe(true);
    expect(calls.some((call) => call.url.endsWith('/index'))).toBe(false);
  });

  it('search sends quantization rescore params', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0.1, 0.2, 0.3, 0.4]);
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    expect(search?.body).toMatchObject({
      params: { quantization: { rescore: true, oversampling: 2 } },
    });
  });

  it('honors QDRANT_QUANTIZATION_RESCORE=false on the search path', async () => {
    process.env.QDRANT_QUANTIZATION_RESCORE = 'false';
    resetEnvForTests();
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0]);
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    expect(search?.body).toMatchObject({
      params: { quantization: { rescore: false, oversampling: 2 } },
    });
  });

  it('binary quantization env changes collection create body and oversampling', async () => {
    process.env.QDRANT_QUANTIZATION = 'binary';
    resetEnvForTests();
    const { fetcher, calls } = makeFetcher({ collectionExists: false });
    const client = createQdrantClient({ fetcher, vectorSize: 4 });
    await client.ensureCollection();
    const create = calls.find(
      (c) => c.method === 'PUT' && c.url.endsWith('/collections/events_test'),
    );
    expect(create?.body).toMatchObject({
      quantization_config: { binary: { always_ram: true } },
      vectors: { on_disk: true },
      on_disk_payload: true,
    });
    await client.search('team-A', 'user-1', [0, 0, 0, 0]);
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    expect(search?.body).toMatchObject({
      params: { quantization: { rescore: true, oversampling: 4 } },
    });
  });

  it('search filter ALWAYS includes team_id in must (load-bearing)', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0.1, 0.2, 0.3, 0.4]);
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    const body = search.body as { filter: { must: { key: string; match: { value: string } }[] } };
    const teamFilter = body.filter.must.find((m) => m.key === 'team_id');
    expect(teamFilter).toEqual({ key: 'team_id', match: { value: 'team-A' } });
  });

  it('ranks candidates from team-filtered stored event vectors without embedding', async () => {
    const { fetcher, calls, setSearchResult, setStoredVectorResult } = makeFetcher({
      collectionExists: true,
      vectorSize: 4,
    });
    setStoredVectorResult([
      { id: 'anchor-point', vector: [1, 0, 0, 0], payload: samplePayload },
      {
        id: 'anchor-point-2',
        vector: [0, 1, 0, 0],
        payload: {
          ...samplePayload,
          event_id: 'ev-2',
          source_kind: 'calendar_event',
          source_scope: 'calendar_event',
          source_id: 'calendar-event-2',
        },
      },
    ]);
    setSearchResult([
      {
        id: 'candidate-point',
        score: 0.9,
        payload: { ...samplePayload, event_id: 'candidate-1', source_id: 'candidate-1' },
      },
    ]);
    const client = createQdrantClient({ fetcher, vectorSize: 4 });

    await expect(
      client.searchByStoredEventVectors('team-A', 'user-1', ['ev-1', 'ev-2'], ['candidate-1']),
    ).resolves.toMatchObject([{ score: 0.9 }]);

    const scroll = calls.find((call) => call.url.endsWith('/points/scroll'));
    const scrollBody = scroll?.body as {
      filter?: { must?: unknown[] };
      with_vector?: boolean;
    };
    expect(scrollBody.with_vector).toBe(true);
    expect(scrollBody.filter?.must).toEqual(
      expect.arrayContaining([
        { key: 'team_id', match: { value: 'team-A' } },
        { key: 'event_id', match: { any: ['ev-1', 'ev-2'] } },
        { key: 'chunk_index', match: { value: 0 } },
      ]),
    );
    const search = calls.find((call) => call.url.endsWith('/points/search'));
    const searchBody = search?.body as {
      vector?: number[];
      filter?: { must?: unknown[] };
      limit?: number;
    };
    expect(searchBody.vector).toEqual([0.5, 0.5, 0, 0]);
    expect(searchBody.filter?.must).toEqual(
      expect.arrayContaining([
        { key: 'team_id', match: { value: 'team-A' } },
        { key: 'event_id', match: { any: ['candidate-1'] } },
      ]),
    );
    expect(searchBody.limit).toBe(3);
  });

  it('requests enough stored-vector hits for every candidate event point kind', async () => {
    const { fetcher, calls, setStoredVectorResult } = makeFetcher({
      collectionExists: true,
      vectorSize: 4,
    });
    setStoredVectorResult([{ id: 'anchor-point', vector: [1, 0, 0, 0], payload: samplePayload }]);
    const client = createQdrantClient({ fetcher, vectorSize: 4 });

    await client.searchByStoredEventVectors(
      'team-A',
      'user-1',
      ['ev-1'],
      ['candidate-1', 'candidate-2'],
    );

    const search = calls.find((call) => call.url.endsWith('/points/search'));
    expect((search?.body as { limit?: number }).limit).toBe(6);
  });

  it('search filter includes the per-user visibility branches (must+should default semantic)', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0]);
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    const body = search.body as {
      filter: { should: unknown[]; min_should?: unknown };
    };
    // Qdrant's documented must+should default already requires at least
    // one should-clause match when must is present. The bare integer
    // `min_should: 1` is not valid in Qdrant's API spec — verify it is
    // absent so a future version doesn't reject the filter.
    expect(body.filter.min_should).toBeUndefined();
    expect(body.filter.should).toHaveLength(5);
    // Branch 2: private + own author
    expect(body.filter.should[1]).toMatchObject({
      must: [
        { key: 'visibility', match: { value: 'private' } },
        { key: 'author_user_id', match: { value: 'user-1' } },
      ],
    });
    // Branch 3: private + visibility owner
    expect(body.filter.should[2]).toMatchObject({
      must: [
        { key: 'visibility', match: { value: 'private' } },
        { key: 'visibility_owner_user_id', match: { value: 'user-1' } },
      ],
    });
    // Branch 4: specific_users contains userId
    expect(body.filter.should[3]).toMatchObject({
      must: [
        { key: 'visibility', match: { value: 'specific_users' } },
        { key: 'visibility_user_ids', match: { any: ['user-1'] } },
      ],
    });
    // Branch 5: a calendar creator reaches restricted moments they created
    expect(body.filter.should[4]).toMatchObject({
      must: [
        { key: 'visibility', match: { value: 'specific_users' } },
        { key: 'source_kind', match: { value: 'calendar_event' } },
        { key: 'visibility_owner_user_id', match: { value: 'user-1' } },
      ],
    });
  });

  it('throws when teamId or userId is empty (no silent cross-team query)', async () => {
    const { fetcher } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await expect(client.search('', 'user-1', [0, 0, 0, 0])).rejects.toThrow(/teamId/);
    await expect(client.search('team-A', '', [0, 0, 0, 0])).rejects.toThrow(/userId/);
  });

  it('appends optional must-filters (date range, source, entityIds) without dropping team_id', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0], {
      from: new Date('2026-05-01T00:00:00Z'),
      to: new Date('2026-05-21T00:00:00Z'),
      source: 'telegram',
      entityIds: ['ent-1', 'ent-2'],
      embeddingModel: 'openai/text-embedding-3-small',
      limit: 5,
    });
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    const body = search.body as {
      filter: { must: { key: string; match?: unknown; range?: unknown }[] };
      limit: number;
    };
    expect(body.limit).toBe(5);
    const keys = body.filter.must.map((m) => m.key);
    expect(keys).toContain('team_id');
    expect(keys).toContain('occurred_at');
    expect(keys).toContain('source');
    expect(keys).toContain('entity_ids');
    expect(keys).toContain('embedding_model');
  });

  it('forwards semantic pagination offsets to Qdrant', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });

    await client.search('team-A', 'user-1', [0, 0, 0, 0], { limit: 100, offset: 200 });

    const search = calls.find((call) => call.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    expect(search.body).toMatchObject({ limit: 100, offset: 200 });
  });

  it('requireExisting throws on missing collection instead of auto-creating', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: false });
    const client = createQdrantClient({ fetcher, collection: 'events_v2', requireExisting: true });
    await expect(client.ensureCollection()).rejects.toThrow(
      /does not exist.*on-disk collection-copy/,
    );
    // Must NOT have attempted to PUT the collection.
    const creates = calls.filter(
      (c) => c.method === 'PUT' && c.url.endsWith('/collections/events_v2'),
    );
    expect(creates).toHaveLength(0);
  });

  it('honors a collection override (used by the re-embed script)', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher, collection: 'events_v2' });
    await client.search('team-A', 'user-1', [0, 0, 0, 0]);
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    expect(search.url).toContain('/collections/events_v2/points/search');
    expect(client.collectionName()).toBe('events_v2');
  });

  it('getQdrantClient memoizes by (collection, requireExisting) across calls', () => {
    // Without a custom fetcher, the cache should return the same instance.
    const a = getQdrantClient();
    const b = getQdrantClient();
    expect(a).toBe(b);
    // Different collection → different instance.
    const c = getQdrantClient({ collection: 'events_v2' });
    expect(c).not.toBe(a);
    // Same collection but requireExisting flips → different instance
    // (auto-create vs hard-error modes are structurally distinct).
    const d = getQdrantClient({ collection: 'events_v2', requireExisting: true });
    expect(d).not.toBe(c);
  });

  it('getQdrantClient bypasses the cache when a custom fetcher is injected (test isolation)', () => {
    const noopFetcher: (
      ...args: Parameters<typeof globalThis.fetch>
    ) => ReturnType<typeof globalThis.fetch> = () =>
      Promise.resolve(new Response('{}', { status: 200 }));
    const a = getQdrantClient({ fetcher: noopFetcher });
    const b = getQdrantClient({ fetcher: noopFetcher });
    expect(a).not.toBe(b);
  });

  // ---------------------------------------------------------------------------
  // Phase 9 — source_kind discriminator for doc_chunk. The default
  // (timeline-flavoured) search MUST NOT see doc_chunk points;
  // searchDocumentChunks opts in via sourceKind='doc_chunk'.
  // ---------------------------------------------------------------------------

  it('default search excludes doc_chunk points via must_not (timeline isolation)', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0]);
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    const body = search.body as {
      filter: { must_not?: { key: string; match: { any: string[] } }[] };
    };
    expect(body.filter.must_not).toEqual([
      { key: 'source_kind', match: { any: ['doc_chunk', 'meeting_chunk'] } },
    ]);
  });

  it('sourceKind=doc_chunk search MUST source_kind and drops the must_not exclusion', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0], { sourceKind: 'doc_chunk' });
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    const body = search.body as {
      filter: {
        must: unknown[];
        must_not?: unknown[];
      };
    };
    expect(body.filter.must_not).toBeUndefined();
    // sourceKind narrowing is implemented as `should: [match any kinds,
    // legacy-fallback branches]` so callers asking for doc_chunk alone
    // see a should-clause naming doc_chunk.
    const should = body.filter.must.find(
      (m): m is { should: { key: string; match: { any: string[] } }[] } =>
        (m as { should?: unknown }).should !== undefined,
    );
    expect(should?.should[0]).toEqual({
      key: 'source_kind',
      match: { any: ['doc_chunk'] },
    });
  });

  it('sourceKind=doc_chunk search threads documentIds and rootFolder into must', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0], {
      sourceKind: 'doc_chunk',
      documentIds: ['doc-1', 'doc-2'],
      rootFolder: true,
    });
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    const body = search.body as {
      filter: {
        must: unknown[];
      };
    };
    const should = body.filter.must.find(
      (m): m is { should: { must?: unknown[] }[] } =>
        (m as { should?: unknown }).should !== undefined,
    );
    const docBranch = should?.should.find((branch) => Array.isArray(branch.must));
    expect(docBranch?.must).toContainEqual({
      key: 'document_id',
      match: { any: ['doc-1', 'doc-2'] },
    });
    expect(docBranch?.must).toContainEqual({
      should: [{ is_null: { key: 'folder_id' } }, { is_empty: { key: 'folder_id' } }],
    });
  });

  it('sourceKind=doc_chunk search threads documentId and folderIds into must', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0], {
      sourceKind: 'doc_chunk',
      documentId: 'doc-1',
      folderIds: ['folder-a', 'folder-b'],
    });
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    const body = search.body as {
      filter: {
        must: unknown[];
      };
    };
    const should = body.filter.must.find(
      (m): m is { should: { must?: unknown[] }[] } =>
        (m as { should?: unknown }).should !== undefined,
    );
    const docBranch = should?.should.find((branch) => Array.isArray(branch.must));
    const must = docBranch?.must as { key: string; match: { value?: string; any?: string[] } }[];
    const docMust = must.find((m) => m.key === 'document_id');
    expect(docMust?.match.value).toBe('doc-1');
    const folderMust = must.find((m) => m.key === 'folder_id');
    expect(folderMust?.match.any).toEqual(['folder-a', 'folder-b']);
  });

  it('mixed timeline sourceKind narrows fileKind only on the doc_chunk branch', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0], {
      sourceKind: ['raw_event', 'fact', 'doc_chunk'],
      fileKinds: ['captured'],
    });
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    const body = search.body as { filter: { must: unknown[] } };
    const topLevelFileKind = body.filter.must.find(
      (m): m is { key: string } => (m as { key?: string }).key === 'file_kind',
    );
    expect(topLevelFileKind).toBeUndefined();
    const should = body.filter.must.find(
      (m): m is { should: { key?: string; match?: unknown; must?: unknown[] }[] } =>
        (m as { should?: unknown }).should !== undefined,
    );
    expect(should?.should).toContainEqual({
      key: 'source_kind',
      match: { any: ['raw_event', 'fact'] },
    });
    expect(should?.should).toContainEqual({
      must: [
        { key: 'source_kind', match: { value: 'doc_chunk' } },
        { should: [{ key: 'file_kind', match: { any: ['captured'] } }] },
      ],
    });
  });

  it('filters obsolete website evidence before limits without hiding promoted document chunks', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0], {
      sourceKind: ['raw_event', 'fact', 'doc_chunk'],
      fileKinds: ['captured', 'document'],
      obsoleteWebsiteEventIds: ['old'],
      limit: 2,
    });
    interface Condition {
      key?: string;
      match?: { value?: unknown; any?: unknown[] };
      must?: Condition[];
      must_not?: Condition[];
      should?: Condition[];
      is_empty?: { key: string };
    }
    const search = calls.find((call) => call.url.endsWith('/points/search'));
    if (!search) throw new Error('No vector search request');
    const body = search.body as { filter: Condition; limit: number };
    // Evaluate the public Qdrant filter grammar against ranked candidate payloads.
    function matches(condition: Condition, payload: Record<string, unknown>): boolean {
      if (condition.key && condition.match)
        return condition.match.any
          ? condition.match.any.includes(payload[condition.key])
          : condition.match.value === payload[condition.key];
      if (condition.is_empty)
        return (
          payload[condition.is_empty.key] === null || payload[condition.is_empty.key] === undefined
        );
      return (
        (condition.must ?? []).every((part) => matches(part, payload)) &&
        !(condition.must_not ?? []).some((part) => matches(part, payload)) &&
        (!condition.should?.length || condition.should.some((part) => matches(part, payload)))
      );
    }
    const candidates = [
      { id: 'old-event', source_kind: 'raw_event', event_id: 'old' },
      { id: 'old-fact', source_kind: 'fact', event_id: 'old' },
      { id: 'old-capture', source_kind: 'doc_chunk', file_kind: 'captured', event_id: 'old' },
      { id: 'promoted', source_kind: 'doc_chunk', file_kind: 'document', event_id: 'old' },
      {
        id: 'current-capture',
        source_kind: 'doc_chunk',
        file_kind: 'captured',
        event_id: 'current',
      },
      { id: 'current-event', source_kind: 'raw_event', event_id: 'current' },
    ].map((candidate) => ({ team_id: 'team-A', visibility: 'team', ...candidate }));
    expect(body.limit).toBe(2);
    expect(
      candidates
        .filter((candidate) => matches(body.filter, candidate))
        .slice(0, body.limit)
        .map((candidate) => candidate.id),
    ).toEqual(['promoted', 'current-capture']);
  });

  it('document fileKind search admits legacy doc_chunk points without file_kind payloads', async () => {
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0], {
      sourceKind: 'doc_chunk',
      fileKinds: ['document'],
    });
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    const body = search.body as { filter: { must: unknown[] } };
    const should = body.filter.must.find(
      (m): m is { should: { must?: unknown[] }[] } =>
        (m as { should?: unknown }).should !== undefined,
    );
    const docBranch = should?.should.find((branch) => Array.isArray(branch.must));
    expect(docBranch?.must).toContainEqual({
      should: [
        { key: 'file_kind', match: { any: ['document'] } },
        { is_empty: { key: 'file_kind' } },
      ],
    });
  });

  it('documentId / folderIds on a non-doc_chunk search are ignored (no leakage)', async () => {
    // Defense in depth: even if a caller passes documentId without
    // setting sourceKind='doc_chunk', the filter must NOT promote the
    // search into doc-chunk space (which would let timeline tools query
    // documents via a typo).
    const { fetcher, calls } = makeFetcher({ collectionExists: true });
    const client = createQdrantClient({ fetcher });
    await client.search('team-A', 'user-1', [0, 0, 0, 0], {
      documentId: 'doc-1',
      documentIds: ['doc-2'],
      rootFolder: true,
    });
    const search = calls.find((c) => c.url.endsWith('/points/search'));
    if (!search) throw new Error('no search call captured');
    const body = search.body as {
      filter: {
        must: { key: string }[];
        must_not?: unknown;
      };
    };
    const hasDocId = body.filter.must.some((m) => m.key === 'document_id');
    const hasFolder = body.filter.must.some((m) => m.key === 'folder_id');
    expect(hasDocId).toBe(false);
    expect(hasFolder).toBe(false);
    expect(JSON.stringify(body.filter)).not.toContain('folder_id');
    expect(JSON.stringify(body.filter)).not.toContain('document_id');
    // must_not still excludes doc_chunk so the timeline-flavoured search
    // semantics are preserved.
    expect(body.filter.must_not).toBeDefined();
  });

  it('sets the api-key header when QDRANT_API_KEY is configured', async () => {
    let capturedHeaders: Headers | undefined;
    const fetcher: (
      ...args: Parameters<typeof globalThis.fetch>
    ) => ReturnType<typeof globalThis.fetch> = (_input, init) => {
      capturedHeaders = new Headers(init?.headers);
      return Promise.resolve(
        new Response(JSON.stringify({ result: { status: 'green' } }), { status: 200 }),
      );
    };
    const client = createQdrantClient({ fetcher });
    await client.ensureCollection();
    expect(capturedHeaders?.get('api-key')).toBe('test-key');
  });
});

describe('Qdrant cold-start recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(1);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('retries initialization and read-only POSTs without losing isolation', async () => {
    const base = makeFetcher({ collectionExists: true });
    let calls = 0;
    const fetcher: (
      ...args: Parameters<typeof globalThis.fetch>
    ) => ReturnType<typeof globalThis.fetch> = (...args) => {
      calls++;
      if (calls === 1) return Promise.reject(new TypeError('fetch failed'));
      if (calls === 3) return Promise.resolve(new Response('gateway', { status: 502 }));
      return base.fetcher(...args);
    };
    const pending = createQdrantClient({ fetcher }).search('team-A', 'user-1', [1]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toEqual([]);
    expect(calls).toBe(4);
    const search = base.calls.find((c) => c.url.endsWith('/search'));
    expect(JSON.stringify(search?.body)).toContain('team-A');
    expect(JSON.stringify(search?.body)).toContain('user-1');
  });

  it('retries Bun ConnectionRefused and ConnectionReset errors then searches', async () => {
    for (const code of ['ConnectionRefused', 'ConnectionReset']) {
      const base = makeFetcher({ collectionExists: true });
      let calls = 0;
      const fetcher: (
        ...args: Parameters<typeof globalThis.fetch>
      ) => ReturnType<typeof globalThis.fetch> = (...args) => {
        calls++;
        if (calls === 1) {
          return Promise.reject(Object.assign(new Error('Qdrant is asleep'), { code }));
        }
        return base.fetcher(...args);
      };
      const pending = createQdrantClient({ fetcher }).search('team-A', 'user-1', [1]);
      await vi.advanceTimersByTimeAsync(2000);
      expect(await pending).toEqual([]);
      expect(calls).toBeGreaterThan(1);
      const search = base.calls.find((c) => c.url.endsWith('/search'));
      expect(JSON.stringify(search?.body)).toContain('team-A');
      expect(JSON.stringify(search?.body)).toContain('user-1');
    }
  });

  it('turns a persistent Bun ConnectionRefused error into unavailability instead of leaking it', async () => {
    const fetcher = vi.fn(() =>
      Promise.reject(Object.assign(new Error('Qdrant is asleep'), { code: 'ConnectionRefused' })),
    );
    const pending = createQdrantClient({ fetcher })
      .search('t', 'u', [1])
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    const error = await pending;
    expect(error).toBeInstanceOf(QdrantUnavailableError);
    expect(error).not.toHaveProperty('code', 'ConnectionRefused');
    expect(fetcher.mock.calls.length).toBeGreaterThan(1);
  });

  it('shares a 30-second deadline across sequential requests and stops retrying', async () => {
    const fetcher = vi.fn(() => Promise.resolve(new Response('offline', { status: 503 })));
    const context: QdrantOperationContext = {};
    const client = createQdrantClient({ fetcher });
    const pending = client
      .search('team-A', 'user-1', [1], { operation: context })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toBeInstanceOf(QdrantUnavailableError);
    const count = fetcher.mock.calls.length;
    await expect(
      client.search('team-A', 'user-1', [1], { operation: context }),
    ).rejects.toBeInstanceOf(QdrantUnavailableError);
    expect(fetcher.mock.calls.length).toBe(count);
  });

  it('bounds initialization writes to one interactive attempt without replaying them', async () => {
    const base = makeFetcher();
    let writes = 0;
    const fetcher: (
      ...args: Parameters<typeof globalThis.fetch>
    ) => ReturnType<typeof globalThis.fetch> = (...args) => {
      if (args[1]?.method === 'PUT') {
        writes++;
        return new Promise(() => {
          /* Intentionally pending until the operation aborts. */
        });
      }
      return base.fetcher(...args);
    };
    const pending = createQdrantClient({ fetcher })
      .search('t', 'u', [1])
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    const error = await pending;
    expect(error).toBeInstanceOf(QdrantUnavailableError);
    expect(error).toHaveProperty('outcomeUnknown', true);
    expect(writes).toBe(1);
  });

  it('recovers concurrent collection creation by inspecting a known conflict', async () => {
    const base = makeFetcher();
    let creates = 0;
    const fetcher: (
      ...args: Parameters<typeof globalThis.fetch>
    ) => ReturnType<typeof globalThis.fetch> = (...args) => {
      if (args[1]?.method === 'PUT' && fetchUrl(args[0]).endsWith('/collections/events')) {
        creates++;
        if (creates === 2) return Promise.resolve(new Response('already exists', { status: 409 }));
      }
      return base.fetcher(...args);
    };
    const client = createQdrantClient({ fetcher, collection: 'events' });
    expect(await Promise.all([client.search('a', 'u', [1]), client.search('b', 'u', [1])])).toEqual(
      [[], []],
    );
    expect(creates).toBe(2);
  });

  it('cancels an in-flight request immediately', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(
      () =>
        new Promise<Response>(() => {
          /* Intentionally pending until the operation aborts. */
        }),
    );
    const pending = createQdrantClient({ fetcher })
      .search('t', 'u', [1], { operation: { signal: controller.signal } })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    expect(await pending).toHaveProperty('name', 'AbortError');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('honors Retry-After and refuses a delay beyond the operation deadline', async () => {
    const base = makeFetcher({ collectionExists: true });
    const fetcher = vi
      .fn(base.fetcher)
      .mockResolvedValueOnce(new Response('', { status: 503, headers: { 'Retry-After': '2' } }));
    const pending = createQdrantClient({ fetcher }).search('team-A', 'user-1', [1]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    const blocked = vi.fn(() =>
      Promise.resolve(new Response('', { status: 429, headers: { 'Retry-After': '60' } })),
    );
    await expect(
      createQdrantClient({ fetcher: blocked }).ensureCollection(),
    ).rejects.toBeInstanceOf(QdrantUnavailableError);
    expect(blocked).toHaveBeenCalledTimes(1);
  });

  it('does not retry auth errors or malformed success responses and does not leak bodies', async () => {
    for (const response of [
      new Response('private secret', { status: 401 }),
      new Response('private secret'),
      Response.json({ unexpected: 'private secret' }),
    ]) {
      const fetcher = vi.fn(() => Promise.resolve(response));
      const error = await createQdrantClient({ fetcher })
        .ensureCollection()
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain('private secret');
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it('cancels hanging body reads and leaves subsequent initialization usable', async () => {
    const base = makeFetcher({ collectionExists: true });
    const fetcher = vi.fn(base.fetcher).mockResolvedValueOnce(new Response(new ReadableStream()));
    const client = createQdrantClient({ fetcher });
    const controller = new AbortController();
    const pending = client
      .search('team-A', 'user-1', [1], { operation: { signal: controller.signal } })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(await pending).toHaveProperty('name', 'AbortError');
    expect(await client.search('team-A', 'user-1', [1])).toEqual([]);
  });

  it('cancels during backoff without another attempt', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(() => Promise.resolve(new Response('', { status: 502 })));
    const pending = createQdrantClient({ fetcher })
      .search('t', 'u', [1], { operation: { signal: controller.signal } })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    expect(await pending).toHaveProperty('name', 'AbortError');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('bounds an unresponsive fetch by the operation deadline', async () => {
    const signals: AbortSignal[] = [];
    const fetcher: (
      ...args: Parameters<typeof globalThis.fetch>
    ) => ReturnType<typeof globalThis.fetch> = (_url, init) => {
      if (!init?.signal) throw new Error('Expected request cancellation signal');
      signals.push(init.signal);
      return new Promise(() => {
        /* Intentionally pending until the operation aborts. */
      });
    };
    const pending = createQdrantClient({ fetcher })
      .search('t', 'u', [1])
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toBeInstanceOf(QdrantUnavailableError);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it('isolates cancellation between concurrent initializations', async () => {
    const base = makeFetcher({ collectionExists: true });
    const controller = new AbortController();
    const client = createQdrantClient({ fetcher: base.fetcher });
    const cancelled = client
      .search('t', 'u', [1], { operation: { signal: controller.signal } })
      .catch((e: unknown) => e);
    const successful = client.search('t', 'u', [1]);
    controller.abort();
    expect(await cancelled).toHaveProperty('name', 'AbortError');
    expect(await successful).toEqual([]);
  });

  it('preflights mutations but never replays an ambiguous write or snapshot', async () => {
    for (const snapshot of [false, true]) {
      const base = makeFetcher({ collectionExists: true });
      let writes = 0;
      const fetcher: (
        ...args: Parameters<typeof globalThis.fetch>
      ) => ReturnType<typeof globalThis.fetch> = (url, init) => {
        if (init?.method !== 'GET') {
          writes++;
          return Promise.reject(new TypeError('fetch failed'));
        }
        return base.fetcher(url, init);
      };
      const client = createQdrantClient({ fetcher });
      const error = await (snapshot ? client.createSnapshot() : client.deletePoints(['id'])).catch(
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(QdrantUnavailableError);
      expect(error).toHaveProperty('outcomeUnknown', true);
      expect(writes).toBe(1);
      expect(base.calls.length).toBe(2);
    }
  });

  it('does not report deletion success when verification is unavailable', async () => {
    const base = makeFetcher({ collectionExists: true });
    const fetcher: (
      ...args: Parameters<typeof globalThis.fetch>
    ) => ReturnType<typeof globalThis.fetch> = (url, init) => {
      if (init?.method === 'POST' && fetchUrl(url).endsWith('/points'))
        return Promise.resolve(new Response('', { status: 503 }));
      return base.fetcher(url, init);
    };
    const pending = createQdrantClient({ fetcher })
      .deletePoints(['id'], { verifyDeleted: true })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toBeInstanceOf(QdrantUnavailableError);
  });

  it('fails closed when point verification returns malformed data or collection-not-found', async () => {
    for (const response of [
      Response.json({ result: null }),
      new Response('not found', { status: 404 }),
    ]) {
      const base = makeFetcher({ collectionExists: true });
      const fetcher: (
        ...args: Parameters<typeof globalThis.fetch>
      ) => ReturnType<typeof globalThis.fetch> = (url, init) =>
        init?.method === 'POST' && fetchUrl(url).endsWith('/points')
          ? Promise.resolve(response)
          : base.fetcher(url, init);
      await expect(
        createQdrantClient({ fetcher }).deletePoints(['id'], { verifyDeleted: true }),
      ).rejects.toThrow('verification failed');
    }
  });

  it('allows long writes and snapshots their separate execution budgets without replay', async () => {
    for (const snapshot of [false, true]) {
      const base = makeFetcher({ collectionExists: true });
      let writes = 0;
      const fetcher: (
        ...args: Parameters<typeof globalThis.fetch>
      ) => ReturnType<typeof globalThis.fetch> = (url, init) => {
        if (init?.method !== 'GET') {
          writes++;
          return new Promise(() => {
            /* Intentionally pending until the operation aborts. */
          });
        }
        return base.fetcher(url, init);
      };
      const client = createQdrantClient({ fetcher });
      let settled = false;
      const result = withQdrantOperation<unknown>({}, () =>
        snapshot ? client.createSnapshot() : client.deletePoints(['id']),
      )
        .catch((e: unknown) => e)
        .finally(() => {
          settled = true;
        });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync((snapshot ? 600_000 : 120_000) - 30_000);
      expect(await result).toMatchObject({ outcomeUnknown: true });
      expect(writes).toBe(1);
    }
  });

  it('verifies deletion after a long mutation inside an agent operation', async () => {
    const base = makeFetcher({ collectionExists: true });
    let verified = false;
    const fetcher: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch> = async (
      url,
      init,
    ) => {
      if (fetchUrl(url).includes('/points/delete')) {
        await new Promise((resolve) => setTimeout(resolve, 45_000));
        return new Response(JSON.stringify({ result: true }));
      }
      if (fetchUrl(url).endsWith('/points') && init?.method === 'POST') {
        verified = true;
        return new Response(JSON.stringify({ result: [] }));
      }
      return base.fetcher(url, init);
    };
    const result = withQdrantOperation({}, () =>
      createQdrantClient({ fetcher }).deletePoints(['id'], { verifyDeleted: true }),
    );
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(result).resolves.toBeUndefined();
    expect(verified).toBe(true);
  });
});
