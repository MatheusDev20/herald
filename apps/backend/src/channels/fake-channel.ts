import { setTimeout as sleep } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import type { ChannelAdapter, OutgoingMessage, SendResult } from './channel.js';

/**
 * `simulate` picks how a message behaves:
 *   transient   fails, but may be retried
 *   permanent   fails for good
 *   lost_reply  is sent, but Herald never hears back
 *   hang        never answers
 * `times` limits it to the first N attempts, so { simulate: 'transient', times: 2 }
 * is delivered on the third. Any other payload is just delivered.
 *
 * Two more knobs slow every attempt down, to watch concurrency:
 *   delayMs   how long the provider takes to answer (default 50). Waiting: no CPU used
 *   cpuMs     busy computation before sending, like rendering a template. In Node this
 *             blocks the whole worker for that long, so cpuMs sends can't overlap
 */
const ms = z.number().int().min(0).max(60_000);
const payloadSchema = z.object({
  simulate: z.enum(['transient', 'permanent', 'lost_reply', 'hang']).optional(),
  times: z.number().int().positive().optional(),
  delayMs: ms.optional(),
  cpuMs: ms.optional(),
});

/**
 * A fixed amount of work, not a fixed amount of time: `cpuMs` is how long it takes on one free
 * core, measured when the channel is created. Counting time instead would be wrong in a runtime
 * that preempts (Elixir), where a spinner sharing a core would stop early with less work done.
 * It doesn't yield to the event loop. That's the point.
 */
function spin(iterations: number) {
  let x = 0;
  for (let i = 0; i < iterations; i++) x = (x * 31 + i) % 1_000_003;
  return x;
}

function measureIterationsPerMs() {
  spin(5_000_000); // let the JIT optimize it first
  const iterations = 20_000_000;
  const started = performance.now();
  spin(iterations);
  return iterations / (performance.now() - started);
}

export class FakeChannel implements ChannelAdapter {
  private readonly logger = new Logger('FakeChannel');
  private readonly iterationsPerMs = measureIterationsPerMs();
  /** Keeps the result of the work, so the JIT can't skip it. */
  private sink = 0;

  validate(message: OutgoingMessage) {
    const result = payloadSchema.safeParse(message.payload);
    return result.success ? undefined : z.prettifyError(result.error);
  }

  async send(message: OutgoingMessage): Promise<SendResult> {
    const { simulate, times = Infinity, delayMs = 50, cpuMs = 0 } = payloadSchema.parse(
      message.payload,
    );
    if (cpuMs > 0) this.sink ^= spin(Math.round(cpuMs * this.iterationsPerMs));
    await sleep(delayMs); // a provider's network latency

    switch (message.attempt <= times ? simulate : undefined) {
      case 'transient':
        return { outcome: 'transient_failure', reason: 'Fake provider is unavailable' };
      case 'permanent':
        return { outcome: 'permanent_failure', reason: 'Fake provider rejected the recipient' };
      case 'hang':
        return new Promise(() => {});
      case 'lost_reply':
        this.logger.log(`Sent ${message.id} to ${message.recipient}, but the reply was lost`);
        throw new Error('Connection closed before the reply');
      case undefined:
        this.logger.log(`Sent ${message.id} to ${message.recipient}`);
        return { outcome: 'delivered' };
    }
  }
}
