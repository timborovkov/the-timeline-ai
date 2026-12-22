import { PGlite } from '@electric-sql/pglite';
import { type Db, entities, objectSummaries, teams } from '@timeline/db';
import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { drizzle } from 'drizzle-orm/pglite';

import { cleanUpHiddenSummaries } from '#src/scripts/hidden-summary-cleanup.js';
import { applyDbMigrations } from '#src/test/pglite.js';

const teamId = '11111111-1111-4111-8111-111111111111';
const entityId = '22222222-2222-4222-8222-222222222222';

describe('hidden summary cleanup script', () => {
  it('reports affected summaries without changing them in a dry run', async () => {
    const pg = new PGlite();
    try {
      await applyDbMigrations(pg);
      const db = drizzle(pg) as unknown as Db;
      await db.insert(teams).values({ id: teamId, slug: 'cleanup', name: 'Cleanup' });
      await db
        .insert(entities)
        .values({ id: entityId, teamId, type: 'company', canonicalName: 'Example' });
      await db.insert(objectSummaries).values({
        teamId,
        entityId,
        status: 'ready',
        plainText: 'Synthetic hidden text',
        // The cited event no longer exists, so nobody can see it.
        sourceRefs: [{ kind: 'timeline_event', id: '33333333-3333-4333-8333-333333333333' }],
      });

      expect(await cleanUpHiddenSummaries(db, teamId, { execute: false })).toEqual({
        teamId,
        found: 1,
        removed: 0,
        failed: 0,
      });
      expect(await db.select({ text: objectSummaries.plainText }).from(objectSummaries)).toEqual([
        { text: 'Synthetic hidden text' },
      ]);
    } finally {
      await pg.close();
    }
  });
});
