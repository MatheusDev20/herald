import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const server = 'postgres://herald:herald@localhost:5433';

/** Recreates the herald_test database. Never touches the development one. */
export default async function setup() {
  const admin = new pg.Client(`${server}/herald`);
  await admin.connect();
  await admin.query('drop database if exists herald_test with (force)');
  await admin.query('create database herald_test');
  await admin.end();

  const client = new pg.Client(`${server}/herald_test`);
  await client.connect();
  await migrate(drizzle(client), { migrationsFolder: './drizzle' });
  await client.end();
}
