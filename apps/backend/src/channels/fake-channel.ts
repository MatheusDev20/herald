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
 */
const payloadSchema = z.object({
  simulate: z.enum(['transient', 'permanent', 'lost_reply', 'hang']).optional(),
  times: z.number().int().positive().optional(),
});

export class FakeChannel implements ChannelAdapter {
  private readonly logger = new Logger('FakeChannel');

  validate(message: OutgoingMessage) {
    const result = payloadSchema.safeParse(message.payload);
    return result.success ? undefined : z.prettifyError(result.error);
  }

  async send(message: OutgoingMessage): Promise<SendResult> {
    const { simulate, times = Infinity } = payloadSchema.parse(message.payload);
    await sleep(50); // a provider's network latency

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
