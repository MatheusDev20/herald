import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const server = 'postgres://herald:herald@localhost:5433';
const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

/** Recreates a test database. Never touches the development one. */
export async function createTestDatabase(name: `herald_test${string}`) {
  const admin = new pg.Client(`${server}/herald`);
  await admin.connect();
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  await admin.end();

  const client = new pg.Client(`${server}/${name}`);
  await client.connect();
  await migrate(drizzle(client), { migrationsFolder });
  await client.end();
}

export function connectTestDatabase() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const db = drizzle(pool);
  const clearDatabase = async () => {
    await db.execute(
      sql`truncate tenants, api_keys, users, sessions, batches, messages, delivery_attempts, queue_jobs restart identity`,
    );
  };
  return { pool, db, clearDatabase };
}
