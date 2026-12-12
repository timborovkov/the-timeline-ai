import { PGlite } from '@electric-sql/pglite';
import { entities, type Db } from '@timeline/db';
import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { drizzle } from 'drizzle-orm/pglite';

import { lookupMentions } from '#src/extract/lookup.js';
import { applyDbMigrations } from '#src/test/pglite.js';

const TEAM_ID = '11111111-1111-1111-1111-111111111111';

async function createTestDb(): Promise<{ pg: PGlite; db: Db }> {
  const pg = new PGlite();
  await applyDbMigrations(pg);
  await pg.exec(`
    INSERT INTO teams (id, slug, name)
    VALUES ('${TEAM_ID}', 'agentic', 'Agentic Core');
  `);
  return { pg, db: drizzle(pg) as unknown as Db };
}

describe('lookupMentions', () => {
  // Production extraction may bind existing aliases but must never rewrite canonical memory.
  it('looks up existing aliases without recording new aliases or creating unmatched entities', async () => {
    const { pg, db } = await createTestDb();
    try {
      const [entity] = await db
        .insert(entities)
        .values({ teamId: TEAM_ID, type: 'company', canonicalName: 'Acme', aliases: ['ACME Inc'] })
        .returning();
      expect(
        await lookupMentions(
          db,
          TEAM_ID,
          [
            { name: 'acme inc', type: 'company', role: 'subject', aliases: ['New alias'] },
            { name: 'Unmatched', type: 'company', role: 'object' },
          ],
          'Acme Inc works with Unmatched.',
        ),
      ).toEqual([entity?.id, null]);
      expect(await db.select().from(entities)).toEqual([
        expect.objectContaining({ id: entity?.id, aliases: ['ACME Inc'] }),
      ]);
    } finally {
      await pg.close();
    }
  }, 60_000);

  it('does not match mentions to archived objects', async () => {
    const { pg, db } = await createTestDb();
    try {
      await db.insert(entities).values({
        teamId: TEAM_ID,
        type: 'company',
        canonicalName: 'Dormant migration',
        aliases: ['Dormant'],
        archivedAt: new Date('2026-01-01T00:00:00.000Z'),
      });

      expect(
        await lookupMentions(
          db,
          TEAM_ID,
          [{ name: 'Dormant migration', type: 'company', role: 'subject' }],
          'Dormant migration was mentioned.',
        ),
      ).toEqual([null]);
    } finally {
      await pg.close();
    }
  }, 60_000);
});
