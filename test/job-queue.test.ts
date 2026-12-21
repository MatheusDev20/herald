import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { JobQueue } from '../src/queue/job-queue.js';
import { PostgresQueue } from '../src/queue/postgres-queue.js';
import { RedisQueue } from '../src/queue/redis-queue.js';
import { clearDatabase, db, pool } from './helpers.js';

const VISIBILITY_MS = 300;

/** What every adapter must do. Each call returns a connection to the queue called `name`. */
const adapters: Record<string, (name: string) => Promise<JobQueue>> = {
  postgres: async () => new PostgresQueue(db, VISIBILITY_MS),
  redis: (name) => RedisQueue.connect(loadConfig().REDIS_URL, `herald:test:${name}`, VISIBILITY_MS),
};

afterAll(() => pool.end());

describe.each(Object.entries(adapters))('%s queue', (_, connect) => {
  let a: JobQueue;
  let b: JobQueue;

  beforeEach(async () => {
    await clearDatabase();
    const name = randomUUID();
    a = await connect(name);
    b = await connect(name);
  });
  afterEach(() => Promise.all([a.close(), b.close()]));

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
