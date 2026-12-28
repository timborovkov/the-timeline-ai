import { closeDb, getDb, getDbClient, migrateDatabase, type Db } from '@timeline/db';

interface PostgresFixture {
  db: Db;
  /** Run fixture SQL. Not for the behavior under test, which goes through `db`. */
  exec: (statements: string) => Promise<void>;
  close: () => Promise<void>;
}

/**
 * A migrated throwaway database reached through the application's own `getDb()`.
 * PGlite has a different driver, so use this for what only postgres.js does:
 * parameter encoding, error shapes and concurrent locks.
 */
export async function createPostgresFixture(): Promise<PostgresFixture> {
  const serverUrl = process.env.TEST_POSTGRES_URL;
  if (!serverUrl) throw new Error('TEST_POSTGRES_URL is required for the postgres test group');
  const url = new URL(serverUrl);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw new Error('TEST_POSTGRES_URL must point at a local disposable server');

  const name = `timeline_test_${crypto.randomUUID().replaceAll('-', '')}`;
  const previousUrl = process.env.DATABASE_URL;
  await onServer(serverUrl, `CREATE DATABASE ${name}`);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.toString();
  await migrateDatabase({ url: url.toString() });

  return {
    db: getDb(),
    exec: async (statements) => {
      await getDbClient().unsafe(statements);
    },
    close: async () => {
      await onServer(serverUrl, `DROP DATABASE ${name} WITH (FORCE)`);
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
    },
  };
}

async function onServer(serverUrl: string, statement: string): Promise<void> {
  await closeDb();
  process.env.DATABASE_URL = serverUrl;
  await getDbClient().unsafe(statement);
  await closeDb();
}
