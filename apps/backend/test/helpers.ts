import 'reflect-metadata';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { loadConfig, type Config } from '../src/config.js';
import { BatchesService } from '../src/batches/batches.service.js';
import { MessageStore } from '../src/delivery/message-store.js';
import { TenantsService, type Limits } from '../src/tenants/tenants.service.js';

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
export const db = drizzle(pool);

export async function clearDatabase() {
  await db.execute(
    sql`truncate tenants, api_keys, users, sessions, batches, messages, delivery_attempts, queue_jobs restart identity`,
  );
}

export const newStore = (overrides: Partial<Config> = {}) =>
  new MessageStore(db, { ...loadConfig(), ...overrides });

/** Saves a batch directly, without the HTTP layer. */
export async function seedBatch(count: number, limits: Partial<Limits> = {}) {
  const tenants = new TenantsService(db);
  const tenant = await tenants.create('Acme');
  await tenants.updateLimits(tenant.id, { maxProcessing: 1_000, ...limits });
  const batches = new BatchesService(db);
  const batchId = await batches.submit(tenant.id, {
    idempotencyKey: 'seed',
    channel: 'fake',
    messages: Array.from({ length: count }, (_, i) => ({ recipient: `user-${i}`, payload: {} })),
  });
  return { tenantId: tenant.id, read: () => batches.get(tenant.id, batchId) };
}

export async function publishedIds(store: MessageStore, channels = ['fake']) {
  const ids: string[] = [];
  await store.publishDue(10_000, channels, async (due) => void ids.push(...due));
  return ids;
}
