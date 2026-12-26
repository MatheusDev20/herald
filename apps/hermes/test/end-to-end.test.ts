import { setTimeout as sleep } from 'node:timers/promises';
import { createApi } from '@herald/backend/create-api';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WorkerModule } from '../src/worker.module.js';
import { clearDatabase, pool } from './helpers.js';

// The only place Hermes meets the API's code: a batch goes in over HTTP, and its result comes out.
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

async function request(path: string, headers: object, body?: unknown) {
  const response = await fetch(url + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return (await response.json()) as any;
}

describe.each(['postgres', 'redis'])('delivery through the %s queue', (queue) => {
  let worker: INestApplicationContext;

  beforeAll(async () => {
    process.env.QUEUE = queue;
    worker = await NestFactory.createApplicationContext(WorkerModule, { logger: false });
  });
  afterAll(() => worker.close());

  it('ends every message as delivered or failed, with its history', async () => {
    const tenant = await request('/tenants', { 'x-admin-key': 'test-admin-key' }, { name: 'Acme' });
    const auth = { authorization: `Bearer ${tenant.apiKey}` };
    const payloads = [
      {},
      { simulate: 'transient', times: 2 },
      { simulate: 'transient' },
      { simulate: 'permanent' },
      { simulate: 'nonsense' },
      { simulate: 'lost_reply', times: 1 },
      { simulate: 'hang', times: 1 },
    ];
    const { batchId } = await request('/batches', auth, {
      idempotencyKey: 'key-1',
      channel: 'fake',
      messages: payloads.map((payload, i) => ({ recipient: `user-${i}`, payload })),
    });

    let batch: any;
    do {
      await sleep(50);
      batch = await request(`/batches/${batchId}`, auth);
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
