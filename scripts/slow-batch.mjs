#!/usr/bin/env node
// Sends a batch of slow fake messages, then prints the batch's progress every second until it's
// done. The `processing` column is how many sends are in flight right now: watch it hit the
// workers' concurrency limit.
//
//   HERALD_API_KEY=herald_... pnpm slow-batch [--count 500] [--delay 1000] [--cpu 0]
//
//   --count  messages in the batch (1 to 10000)
//   --delay  delayMs: how long the fake provider takes to answer each one (waiting)
//   --cpu    cpuMs: busy computation per message before sending (CPU)

import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    count: { type: 'string', default: '500' },
    delay: { type: 'string', default: '1000' },
    cpu: { type: 'string', default: '0' },
    api: { type: 'string', default: 'http://localhost:3000' },
  },
});
const count = Number(values.count);
const delayMs = Number(values.delay);
const cpuMs = Number(values.cpu);
const key = process.env.HERALD_API_KEY;
if (!key) {
  console.error('Set HERALD_API_KEY to a tenant API key (see the README).');
  process.exit(1);
}

async function call(method, path, body) {
  const response = await fetch(`${values.api}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(json)}`);
  return json;
}

const payload = { delayMs, ...(cpuMs > 0 && { cpuMs }) };
const { batchId } = await call('POST', '/batches', {
  idempotencyKey: `slow-${Date.now()}`,
  channel: 'fake',
  messages: Array.from({ length: count }, (_, i) => ({ recipient: `user-${i}`, payload })),
});

console.log(`Batch ${batchId}: ${count} messages, payload ${JSON.stringify(payload)}`);
console.log('');
console.log('   time   pending  processing  delivered  failed   done/s');

const started = Date.now();
let peak = 0;
let lastDone = 0;
for (;;) {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const { progress, complete } = await call('GET', `/batches/${batchId}`);
  const done = progress.delivered + progress.failed;
  peak = Math.max(peak, progress.processing);
  const seconds = ((Date.now() - started) / 1000).toFixed(0).padStart(5);
  const row = [progress.pending, progress.processing, progress.delivered, progress.failed, done - lastDone];
  console.log(`  ${seconds}s ${row.map((n, i) => String(n).padStart([9, 12, 11, 8, 9][i])).join('')}`);
  lastDone = done;
  if (complete) break;
}

const total = (Date.now() - started) / 1000;
console.log('');
console.log(`Done in about ${total.toFixed(0)}s: ${(count / total).toFixed(1)} messages/s.`);
console.log(`At most ${peak} in processing at once. That's the concurrency you actually got.`);
