import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { loadConfig, type Config } from '@herald/shared/config';
import { batches, deliveryAttempts, messages, tenants } from '@herald/shared/db/schema';
import { connectTestDatabase } from '@herald/shared/testing';
import { asc, eq } from 'drizzle-orm';
import { MessageStore } from '../src/delivery/message-store.js';

export const { pool, db, clearDatabase } = connectTestDatabase();

export const newStore = (overrides: Partial<Config> = {}) =>
  new MessageStore(db, { ...loadConfig(), ...overrides });

/** Saves a new tenant's batch directly, as the API would. */
export async function seedBatch(count: number, { maxProcessing = 1_000 } = {}) {
  const [tenant] = await db.insert(tenants).values({ name: 'Acme', maxProcessing }).returning();
  const tenantId = tenant!.id;
  const [batch] = await db
    .insert(batches)
    .values({ tenantId, idempotencyKey: randomUUID(), requestHash: '', channel: 'fake' })
    .returning();
  const batchId = batch!.id;
  await db.insert(messages).values(
    Array.from({ length: count }, (_, position) => ({
      batchId,
      tenantId,
      position,
      recipient: `user-${position}`,
      payload: {},
    })),
  );

  const read = async () => {
    const rows = await db
      .select()
      .from(messages)
      .where(eq(messages.batchId, batchId))
      .orderBy(asc(messages.position));
    const attempts = await db.select().from(deliveryAttempts).orderBy(asc(deliveryAttempts.number));
    return rows.map((row) => ({
      ...row,
      history: attempts.filter((attempt) => attempt.messageId === row.id),
    }));
  };
  return { tenantId, read };
}

export async function publishedIds(store: MessageStore, channels = ['fake']) {
  const ids: string[] = [];
  await store.publishDue(10_000, channels, async (due) => void ids.push(...due));
  return ids;
}
