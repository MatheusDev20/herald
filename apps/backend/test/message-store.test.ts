import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { clearDatabase, db, newStore, pool, publishedIds, seedBatch } from './helpers.js';

beforeEach(clearDatabase);
afterAll(() => pool.end());

it('lets only one of many concurrent workers claim each message', async () => {
  await seedBatch(200);
  const store = newStore();
  const ids = await publishedIds(store);
  const claims = await Promise.all(Array.from({ length: 8 }, () => store.claim(ids, ['fake'])));
  expect(claims.flat()).toHaveLength(200);
  expect(new Set(claims.flat().map((message) => message.id)).size).toBe(200);
});

it('publishes again when publishing failed, and only once when it worked', async () => {
  await seedBatch(3);
  const store = newStore();
  const brokerDown = store.publishDue(10, () => Promise.reject(new Error('broker down')));
  await expect(brokerDown).rejects.toThrow('broker down');
  expect(await publishedIds(store)).toHaveLength(3);
  expect(await publishedIds(store)).toHaveLength(0);
});

it('publishes again when the queue lost a job', async () => {
  await seedBatch(1);
  const store = newStore({ REQUEUE_AFTER_MS: 50 });
  expect(await publishedIds(store)).toHaveLength(1);
  await sleep(80);
  expect(await publishedIds(store)).toHaveLength(1);
});

it('does not publish or claim a retry before its backoff is over', async () => {
  await seedBatch(1);
  const store = newStore({ RETRY_DELAYS_MS: [60_000] });
  const ids = await publishedIds(store);
  const [message] = await store.claim(ids, ['fake']);
  await store.finish(message!, { outcome: 'transient_failure', reason: 'down' });
  expect(await publishedIds(store)).toEqual([]);
  expect(await store.claim(ids, ['fake'])).toEqual([]);
});

it('recovers a message whose worker died, and ignores that worker if it comes back', async () => {
  const batch = await seedBatch(1);
  const store = newStore({ STUCK_TIMEOUT_MS: 50, RETRY_DELAYS_MS: [1] });
  const [first] = await store.claim(await publishedIds(store), ['fake']);

  expect(await store.recoverStuck()).toBe(0);
  await sleep(80);
  expect(await store.recoverStuck()).toBe(1);
  await sleep(10);

  const [second] = await store.claim(await publishedIds(store), ['fake']);
  expect(second!.attempt).toBe(2);
  expect(await store.finish(first!, { outcome: 'permanent_failure', reason: 'late' })).toBe(false);
  expect(await store.finish(second!, { outcome: 'delivered' })).toBe(true);

  const { messages } = await batch.read();
  expect(messages[0]!.status).toBe('delivered');
  expect(messages[0]!.attempts.map((attempt) => attempt.outcome)).toEqual(['lost', 'delivered']);
});

it('fails a message that kills its worker every time', async () => {
  const batch = await seedBatch(1);
  const store = newStore({ STUCK_TIMEOUT_MS: 1, RETRY_DELAYS_MS: [1] });
  for (let i = 0; i < 2; i++) {
    await store.claim(await publishedIds(store), ['fake']);
    await sleep(10);
    await store.recoverStuck();
    await sleep(10);
  }
  expect((await batch.read()).messages[0]!.failure?.code).toBe('retries_exhausted');
});

it('leaves a message for a channel it cannot send to a worker that can', async () => {
  const batch = await seedBatch(1);
  // A channel this build doesn't know yet, as if a newer API had accepted it.
  await db.execute(sql`update batches set channel = 'whatsapp'`);
  const store = newStore();
  const ids = await publishedIds(store);

  expect(await store.claim(ids, ['fake'])).toEqual([]);
  const { messages } = await batch.read();
  expect(messages[0]!.status).toBe('pending');
  expect(messages[0]!.attempts).toEqual([]);

  const [claimed] = await store.claim(ids, ['fake', 'whatsapp']);
  expect(claimed!.channel).toBe('whatsapp');
});
