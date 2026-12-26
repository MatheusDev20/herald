import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '@herald/shared/config';
import type { JobQueue } from '../src/queue/job-queue.js';
import { PostgresQueue } from '../src/queue/postgres-queue.js';
import { RedisQueue } from '../src/queue/redis-queue.js';
import { clearDatabase, db, pool } from './helpers.js';

const VISIBILITY_MS = 300;

const redis = createClient({ url: loadConfig().REDIS_URL });
const stream = (name: string) => `herald:test:${name}`;

/**
 * What every adapter must do. `connect` returns a connection to the queue called `name`, and
 * `remove` deletes that queue afterwards.
 */
const adapters: Record<
  string,
  { connect: (name: string) => Promise<JobQueue>; remove: (name: string) => Promise<unknown> }
> = {
  postgres: {
    connect: async () => new PostgresQueue(db, VISIBILITY_MS),
    remove: async () => {}, // clearDatabase empties queue_jobs
  },
  redis: {
    connect: (name) => RedisQueue.connect(loadConfig().REDIS_URL, stream(name), VISIBILITY_MS),
    remove: (name) => redis.del(stream(name)),
  },
};

beforeAll(() => redis.connect());
afterAll(() => Promise.all([pool.end(), redis.close()]));

describe.each(Object.entries(adapters))('%s queue', (_, { connect, remove }) => {
  let name: string;
  let a: JobQueue;
  let b: JobQueue;

  beforeEach(async () => {
    await clearDatabase();
    name = randomUUID();
    a = await connect(name);
    b = await connect(name);
  });
  afterEach(async () => {
    await Promise.all([a.close(), b.close()]);
    await remove(name);
  });

  const ids = (count: number) => Array.from({ length: count }, () => randomUUID());

  it('delivers what was published, up to the limit', async () => {
    const published = ids(5);
    await a.publish(published);
    const first = await a.receive(3);
    const second = await a.receive(3);
    expect(first).toHaveLength(3);
    expect([...first, ...second].map((job) => job.messageId).sort()).toEqual(published.sort());
  });

  it('returns nothing when empty', async () => {
    expect(await a.receive(10)).toEqual([]);
  });

  it('gives concurrent workers different jobs', async () => {
    const published = ids(100);
    await a.publish(published);
    const received = (await Promise.all([a.receive(50), b.receive(50)])).flat();
    const rest = await a.receive(100); // a worker may get fewer than its limit under contention
    const all = [...received, ...rest].map((job) => job.messageId);
    expect(all.sort()).toEqual(published.sort());
  });

  it('redelivers a job that was never acked, but not one that was', async () => {
    const [lost, done] = ids(2) as [string, string];
    await a.publish([lost, done]);
    const jobs = await a.receive(2);
    await a.ack(jobs.filter((job) => job.messageId === done));

    expect(await b.receive(10)).toEqual([]);
    await sleep(VISIBILITY_MS + 100);
    expect((await b.receive(10)).map((job) => job.messageId)).toEqual([lost]);
  });
});

describe('redis queue consumers', () => {
  const consumers = async (name: string) => redis.xInfoConsumers(stream(name), 'workers');
  let name: string;

  beforeEach(() => (name = randomUUID()));
  afterEach(() => redis.del(stream(name)));

  it('removes its consumer when it closes, unless it holds jobs', async () => {
    const idle = await RedisQueue.connect(loadConfig().REDIS_URL, stream(name), VISIBILITY_MS);
    const busy = await RedisQueue.connect(loadConfig().REDIS_URL, stream(name), VISIBILITY_MS);
    await idle.receive(1);
    await busy.publish([randomUUID()]);
    await busy.receive(1); // never acked

    await Promise.all([idle.close(), busy.close()]);
    expect((await consumers(name)).map((consumer) => consumer.pending)).toEqual([1]);
  });

  it('removes consumers of workers that stopped without closing, once they hold no jobs', async () => {
    await redis.xGroupCreate(stream(name), 'workers', '0', { MKSTREAM: true });
    await redis.xGroupCreateConsumer(stream(name), 'workers', 'crashed-worker');
    await sleep(VISIBILITY_MS + 50);

    const queue = await RedisQueue.connect(loadConfig().REDIS_URL, stream(name), VISIBILITY_MS);
    expect(await consumers(name)).toEqual([]);
    await queue.close();
  });
});
