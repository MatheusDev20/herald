import { expect, it } from 'vitest';
import { FakeChannel } from '../src/channels/fake-channel.js';

const channel = new FakeChannel();
const message = (payload: unknown) => ({ id: 'm1', recipient: 'ana', payload, attempt: 1 });

it('accepts delayMs and cpuMs, and refuses bad values', () => {
  expect(channel.validate(message({ delayMs: 0, cpuMs: 10 }))).toBeUndefined();
  expect(channel.validate(message({ delayMs: -1 }))).toContain('delayMs');
  expect(channel.validate(message({ cpuMs: 60_001 }))).toContain('cpuMs');
  expect(channel.validate(message({ delayMs: 'slow' }))).toContain('delayMs');
});

it('waits delayMs and burns cpuMs before answering', async () => {
  const started = performance.now();
  const result = await channel.send(message({ delayMs: 100, cpuMs: 50 }));
  expect(result).toEqual({ outcome: 'delivered' });
  expect(performance.now() - started).toBeGreaterThanOrEqual(145);
});
