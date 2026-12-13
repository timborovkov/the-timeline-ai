/**
 * In-memory stand-in for the Qdrant REST surface the shared client uses. It stores
 * upserted points and evaluates payload filters (must/should/must_not, match value/any,
 * is_empty/is_null, range) so tests prove which vectors a caller can actually reach.
 */

type Payload = Record<string, unknown>;
interface StoredPoint {
  id: string;
  vector: number[];
  payload: Payload;
}
type Fetcher = (
  ...args: Parameters<typeof globalThis.fetch>
) => ReturnType<typeof globalThis.fetch>;

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0);
}

function matchesCondition(payload: Payload, condition: Record<string, unknown>): boolean {
  if ('must' in condition || 'should' in condition || 'must_not' in condition) {
    return matchesFilter(payload, condition);
  }
  if ('is_empty' in condition) {
    const key = (condition.is_empty as { key: string }).key;
    return isEmpty(payload[key]);
  }
  if ('is_null' in condition) {
    const key = (condition.is_null as { key: string }).key;
    return payload[key] === null;
  }
  const key = condition.key as string;
  const value = payload[key];
  const values = Array.isArray(value) ? (value as unknown[]) : [value];
  if ('match' in condition) {
    const match = condition.match as { value?: unknown; any?: unknown[] };
    if ('value' in match) return values.some((candidate) => candidate === match.value);
    if (match.any) return values.some((candidate) => match.any?.includes(candidate));
    return false;
  }
  if ('range' in condition) {
    const range = condition.range as Record<string, number | string>;
    return values.some((candidate) => {
      if (candidate === undefined || candidate === null) return false;
      const n = candidate as number | string;
      return (
        (range.gte === undefined || n >= range.gte) &&
        (range.gt === undefined || n > range.gt) &&
        (range.lte === undefined || n <= range.lte) &&
        (range.lt === undefined || n < range.lt)
      );
    });
  }
  throw new Error(`qdrant-memory: unsupported condition ${JSON.stringify(condition)}`);
}

export function matchesFilter(payload: Payload, filter: unknown): boolean {
  if (!filter) return true;
  const f = filter as {
    must?: Record<string, unknown>[];
    should?: Record<string, unknown>[];
    must_not?: Record<string, unknown>[];
  };
  if (f.must && !f.must.every((c) => matchesCondition(payload, c))) return false;
  if (f.should && f.should.length > 0 && !f.should.some((c) => matchesCondition(payload, c)))
    return false;
  if (f.must_not?.some((c) => matchesCondition(payload, c))) return false;
  return true;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
    na += (a[i] ?? 0) ** 2;
    nb += (b[i] ?? 0) ** 2;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

export function createMemoryQdrant(vectorSize: number): {
  fetcher: Fetcher;
  points: Map<string, StoredPoint>;
} {
  const points = new Map<string, StoredPoint>();
  const select = (filter: unknown) =>
    [...points.values()].filter((point) => matchesFilter(point.payload, filter));

  const fetcher: Fetcher = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url).pathname;
    const method = init?.method ?? 'GET';
    const body = (typeof init?.body === 'string' ? JSON.parse(init.body) : {}) as Record<
      string,
      unknown
    >;

    if (method === 'GET' && /\/collections\/[^/]+$/.test(path)) {
      return json({
        result: {
          status: 'green',
          config: { params: { vectors: { size: vectorSize, distance: 'Cosine' } } },
          payload_schema: { team_id: { data_type: 'keyword', params: { is_tenant: true } } },
        },
      });
    }
    if (method === 'PUT' && path.endsWith('/points')) {
      for (const point of body.points as StoredPoint[]) {
        points.set(point.id, {
          id: point.id,
          vector: point.vector,
          payload: point.payload,
        });
      }
      return json({ result: { status: 'acknowledged' } });
    }
    if (method === 'POST' && path.endsWith('/points/search')) {
      const vector = body.vector as number[];
      const offset = (body.offset as number | undefined) ?? 0;
      const limit = (body.limit as number | undefined) ?? 20;
      const result = select(body.filter)
        .map((point) => ({
          id: point.id,
          score: cosine(vector, point.vector),
          payload: point.payload,
        }))
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(offset, offset + limit);
      return json({ result });
    }
    if (method === 'POST' && path.endsWith('/points/scroll')) {
      const limit = (body.limit as number | undefined) ?? 64;
      const result = select(body.filter)
        .slice(0, limit)
        .map((point) => ({
          id: point.id,
          payload: point.payload,
          ...(body.with_vector ? { vector: point.vector } : {}),
        }));
      return json({ result: { points: result, next_page_offset: null } });
    }
    if (method === 'POST' && path.endsWith('/points/delete')) {
      const ids = body.points as string[] | undefined;
      const doomed = ids ? ids.map(String) : select(body.filter).map((point) => point.id);
      for (const id of doomed) points.delete(id);
      return json({ result: { status: 'acknowledged' } });
    }
    if (method === 'POST' && path.endsWith('/points/count')) {
      return json({ result: { count: select(body.filter).length } });
    }
    if (method === 'POST' && path.endsWith('/points')) {
      const ids = (body.ids as string[]).map(String);
      return json({ result: ids.filter((id) => points.has(id)).map((id) => ({ id })) });
    }
    return json({ status: 'unhandled' }, 500);
  };

  return { fetcher, points };
}
