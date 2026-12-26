import { setTimeout as sleep } from 'node:timers/promises';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WorkerModule } from '../src/app.modules.js';
import { createApi } from '../src/create-api.js';
import { clearDatabase, db, pool } from './helpers.js';

let api: Awaited<ReturnType<typeof createApi>>;
let url: string;

beforeAll(async () => {
  api = await createApi();
  await api.listen(0, '127.0.0.1');
  url = await api.getUrl();
});
beforeEach(clearDatabase);
afterAll(async () => {
  await api.close();
  await pool.end();
});

async function request(method: string, path: string, headers: object, body?: unknown) {
  const response = await fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

async function newTenant() {
  const { body } = await request('POST', '/tenants', { 'x-admin-key': 'test-admin-key' }, { name: 'Acme' });
  const auth = { authorization: `Bearer ${body.apiKey}` };
  return {
    id: body.id as string,
    submit: (batch: unknown) => request('POST', '/batches', auth, batch),
    get: (id: string) => request('GET', `/batches/${id}`, auth),
  };
}

const batchOf = (...payloads: unknown[]) => ({
  idempotencyKey: 'key-1',
  channel: 'fake',
  messages: payloads.map((payload, i) => ({ recipient: `user-${i}`, payload })),
});

const setLimits = (id: string, limits: unknown, key = 'test-admin-key') =>
  request('PATCH', `/tenants/${id}/limits`, { 'x-admin-key': key }, limits);

const countBatches = async () =>
  Number((await db.execute(sql`select count(*) from batches`)).rows[0]!.count);

describe('API', () => {
  it('requires the admin key to create tenants and an API key for batches', async () => {
    expect((await request('POST', '/tenants', {}, { name: 'x' })).status).toBe(401);
    expect((await request('POST', '/batches', { authorization: 'Bearer nope' }, {})).status).toBe(401);
  });

  it('accepts a batch without waiting for delivery', async () => {
    const tenant = await newTenant();
    const { status, body } = await tenant.submit(batchOf({}, {}));
    expect(status).toBe(202);
    const batch = await tenant.get(body.batchId);
    expect(batch.body.progress).toEqual({ total: 2, pending: 2, processing: 0, delivered: 0, failed: 0 });
  });

  it('rejects malformed requests and stores nothing', async () => {
    const tenant = await newTenant();
    const valid = batchOf({});
    for (const bad of [
      {},
      { ...valid, channel: 'pigeon' },
      { ...valid, idempotencyKey: undefined },
      { ...valid, messages: [] },
      { ...valid, messages: [{ payload: {} }] },
      { ...valid, messages: [{ recipient: 'a\0b', payload: {} }] },
      { ...valid, messages: Array(10_001).fill(valid.messages[0]) },
    ]) {
      expect((await tenant.submit(bad)).status).toBe(400);
    }
    expect(await countBatches()).toBe(0);
  });

  it('accepts a full 10,000-message batch', async () => {
    const tenant = await newTenant();
    const { status, body } = await tenant.submit(batchOf(...Array(10_000).fill({})));
    expect(status).toBe(202);
    expect((await tenant.get(body.batchId)).body.progress.pending).toBe(10_000);
  });

  it('creates one batch when the same one is submitted many times at once', async () => {
    const tenant = await newTenant();
    const replies = await Promise.all(Array.from({ length: 10 }, () => tenant.submit(batchOf({}))));
    expect(new Set(replies.map((reply) => reply.status))).toEqual(new Set([202]));
    expect(new Set(replies.map((reply) => reply.body.batchId)).size).toBe(1);
    expect(await countBatches()).toBe(1);
  });

  it('rejects a reused key with different contents', async () => {
    const tenant = await newTenant();
    await tenant.submit(batchOf({}));
    expect((await tenant.submit(batchOf({ other: true }))).status).toBe(422);
  });

  it("keeps tenants apart, even with the same idempotency key", async () => {
    const [a, b] = [await newTenant(), await newTenant()];
    const fromA = await a.submit(batchOf({}));
    const fromB = await b.submit(batchOf({}));
    expect(fromA.body.batchId).not.toBe(fromB.body.batchId);
    expect((await b.get(fromA.body.batchId)).status).toBe(404);
  });
});

describe('unfinished messages limit', () => {
  it('rejects a batch over the limit, saves nothing, and accepts it once there is room', async () => {
    const [tenant, other] = [await newTenant(), await newTenant()];
    await setLimits(tenant.id, { maxUnfinished: 3 });
    const first = batchOf({}, {});
    const second = { ...batchOf({}, {}), idempotencyKey: 'key-2' };
    const accepted = await tenant.submit(first);
    expect(accepted.status).toBe(202);

    const rejected = await tenant.submit(second);
    expect(rejected.status).toBe(429);
    expect(rejected.body.message).toContain('limit of 3');
    expect(await countBatches()).toBe(1);
    // Resending an accepted batch adds nothing, and other tenants have their own limit.
    expect((await tenant.submit(first)).body.batchId).toBe(accepted.body.batchId);
    expect((await other.submit(second)).status).toBe(202);

    await db.execute(sql`update messages set status = 'delivered' where tenant_id = ${tenant.id}`);
    expect((await tenant.submit(second)).status).toBe(202);
  });

  it('answers 422 for a batch that could never fit', async () => {
    const tenant = await newTenant();
    await setLimits(tenant.id, { maxUnfinished: 1 });
    expect((await tenant.submit(batchOf({}, {}))).status).toBe(422);
  });

  it('holds when batches arrive at the same time', async () => {
    const tenant = await newTenant();
    await setLimits(tenant.id, { maxUnfinished: 5 });
    const replies = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        tenant.submit({ ...batchOf({}, {}), idempotencyKey: `key-${i}` }),
      ),
    );
    expect(replies.filter((reply) => reply.status === 202)).toHaveLength(2);
    expect(replies.filter((reply) => reply.status === 429)).toHaveLength(6);
  });
});

describe('weekly limit', () => {
  const batch = (key: string, size: number) => ({
    ...batchOf(...Array(size).fill({})),
    idempotencyKey: key,
  });

  it('counts every message accepted this week, and starts again next week', async () => {
    const [tenant, other] = [await newTenant(), await newTenant()];
    await setLimits(tenant.id, { maxWeekly: 3 });
    const first = await tenant.submit(batch('a', 2));
    // Delivered messages still count.
    await db.execute(sql`update messages set status = 'delivered'`);

    const rejected = await tenant.submit(batch('b', 2));
    expect(rejected.status).toBe(429);
    expect(rejected.body.message).toContain('limit of 3 messages per week');
    expect(await countBatches()).toBe(1);
    expect((await tenant.submit(batch('a', 2))).body.batchId).toBe(first.body.batchId);
    expect((await other.submit(batch('b', 2))).status).toBe(202);
    expect((await tenant.submit(batch('c', 1))).status).toBe(202); // exactly at the limit

    // One second before this week started.
    await db.execute(sql`
      update batches set created_at =
        date_trunc('week', now() at time zone 'UTC') at time zone 'UTC' - interval '1 second'`);
    expect((await tenant.submit(batch('b', 2))).status).toBe(202);
  });

  it('can be raised for one tenant', async () => {
    const tenant = await newTenant();
    await setLimits(tenant.id, { maxWeekly: 1 });
    expect((await tenant.submit(batch('a', 2))).status).toBe(422);
    await setLimits(tenant.id, { maxWeekly: 2 });
    expect((await tenant.submit(batch('a', 2))).status).toBe(202);
  });

  it('holds when batches arrive at the same time', async () => {
    const tenant = await newTenant();
    await setLimits(tenant.id, { maxWeekly: 5 });
    const replies = await Promise.all(
      Array.from({ length: 8 }, (_, i) => tenant.submit(batch(`key-${i}`, 2))),
    );
    expect(replies.filter((reply) => reply.status === 202)).toHaveLength(2);
    expect(replies.filter((reply) => reply.status === 429)).toHaveLength(6);
  });
});

it('lets only the operator change limits, and only to valid ones', async () => {
  const { id } = await newTenant();
  expect((await setLimits(id, { maxProcessing: 5 }, 'nope')).status).toBe(401);
  for (const bad of [{}, { maxProcessing: 0 }, { maxProcessing: 1.5 }, { maxProccessing: 5 }]) {
    expect((await setLimits(id, bad)).status).toBe(400);
  }
  expect((await setLimits(crypto.randomUUID(), { maxProcessing: 5 })).status).toBe(404);
  expect((await setLimits(id, { maxProcessing: 5 })).body).toEqual({
    maxProcessing: 5,
    maxUnfinished: 50_000,
    maxWeekly: 10_000,
  });
});

describe.each(['postgres', 'redis'])('delivery through the %s queue', (queue) => {
  let worker: INestApplicationContext;

  beforeAll(async () => {
    process.env.QUEUE = queue;
    worker = await NestFactory.createApplicationContext(WorkerModule, { logger: false });
  });
  afterAll(() => worker.close());

  it('ends every message as delivered or failed, with its history', async () => {
    const tenant = await newTenant();
    const { body } = await tenant.submit(
      batchOf(
        {},
        { simulate: 'transient', times: 2 },
        { simulate: 'transient' },
        { simulate: 'permanent' },
        { simulate: 'nonsense' },
        { simulate: 'lost_reply', times: 1 },
        { simulate: 'hang', times: 1 },
      ),
    );

    let batch: any;
    do {
      await sleep(50);
      batch = (await tenant.get(body.batchId)).body;
    } while (!batch.complete);

    const summary = batch.messages.map((m: any) => [m.status, m.failure?.code, m.attempts.length]);
    expect(summary).toEqual([
      ['delivered', undefined, 1],
      ['delivered', undefined, 3],
      ['failed', 'retries_exhausted', 5],
      ['failed', 'permanent_failure', 1],
      ['failed', 'invalid_message', 1],
      ['delivered', undefined, 2],
      ['delivered', undefined, 2],
    ]);
  }, 15_000);
});
