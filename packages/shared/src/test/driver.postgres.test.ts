import { expect } from '@timeline/test-support';
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { sql } from 'drizzle-orm';

import { createPostgresFixture } from '#src/test/postgres.js';

let fixture: Awaited<ReturnType<typeof createPostgresFixture>>;

beforeAll(async () => {
  fixture = await createPostgresFixture();
});

afterAll(async () => {
  await fixture.close();
});

describe('application database client', () => {
  it('binds a Date inside a sql template with and without a cast', async () => {
    const at = new Date('2026-01-02T03:04:05.678Z');
    const [row] = await fixture.db.execute<{ same: boolean; earlier: boolean }>(sql`
      SELECT ${at}::timestamptz = '2026-01-02T03:04:05.678Z'::timestamptz AS same,
             '2026-01-02T03:04:05.677Z'::timestamptz < ${at} AS earlier
    `);
    expect(row).toEqual({ same: true, earlier: true });
  });
});
