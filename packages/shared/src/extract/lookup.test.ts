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

  it('resolves same-named mentions by their own aliases and compatibility forms', async () => {
    const { pg, db } = await createTestDb();
    try {
      const [northwind, contoso, fullwidth, cooperation] = await db
        .insert(entities)
        .values([
          { teamId: TEAM_ID, type: 'deal', canonicalName: 'Northwind renewal' },
          { teamId: TEAM_ID, type: 'deal', canonicalName: 'Contoso renewal' },
          { teamId: TEAM_ID, type: 'company', canonicalName: 'ＡＣＭＥ' },
          { teamId: TEAM_ID, type: 'company', canonicalName: 'Ｃｏöperation' },
        ])
        .returning();
      expect(
        await lookupMentions(
          db,
          TEAM_ID,
          [
            { name: 'the renewal', type: 'deal', role: 'subject', aliases: ['Northwind renewal'] },
            { name: 'the renewal', type: 'deal', role: 'object', aliases: ['Contoso renewal'] },
            { name: 'Acme', type: 'company', role: 'subject' },
            { name: 'Coöperation', type: 'company', role: 'object' },
          ],
          'The Northwind renewal moved ahead of the Contoso renewal for Acme and Coöperation.',
        ),
      ).toEqual([northwind?.id, contoso?.id, fullwidth?.id, cooperation?.id]);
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

  it('links through mention aliases, legal suffixes and every workspace object type', async () => {
    const { pg, db } = await createTestDb();
    try {
      const rows = await db
        .insert(entities)
        .values([
          { teamId: TEAM_ID, type: 'company', canonicalName: 'Northwind Oy' },
          { teamId: TEAM_ID, type: 'deal', canonicalName: 'Northwind renewal' },
          { teamId: TEAM_ID, type: 'task', canonicalName: 'Fix checkout timeout' },
          { teamId: TEAM_ID, type: 'incident', canonicalName: 'Checkout outage' },
          { teamId: TEAM_ID, type: 'decision', canonicalName: 'Adopt usage pricing' },
          { teamId: TEAM_ID, type: 'project', canonicalName: 'Helix' },
        ])
        .returning();
      const id = (name: string) => rows.find((row) => row.canonicalName === name)?.id;
      expect(
        await lookupMentions(
          db,
          TEAM_ID,
          [
            { name: 'Northwind, Inc.', type: 'company', role: 'subject' },
            { name: 'the renewal', type: 'deal', role: 'object', aliases: ['Northwind renewal'] },
            { name: 'fix checkout timeout', type: 'task', role: 'object' },
            { name: 'Checkout outage', type: 'incident', role: 'topic' },
            { name: 'Adopt usage pricing', type: 'decision', role: 'topic' },
            { name: 'Helix', type: 'topic', role: 'topic' },
            { name: 'Helix', type: 'company', role: 'topic' },
          ],
          'Northwind renewal depends on the checkout fix.',
        ),
      ).toEqual([
        id('Northwind Oy'),
        id('Northwind renewal'),
        id('Fix checkout timeout'),
        id('Checkout outage'),
        id('Adopt usage pricing'),
        // A generic topic may link to the single object with that name.
        id('Helix'),
        // A specific type still never links across types.
        null,
      ]);
    } finally {
      await pg.close();
    }
  }, 60_000);
});
