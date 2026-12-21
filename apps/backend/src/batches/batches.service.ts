import { createHash } from 'node:crypto';
import {
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Channel } from '../channels/channel.js';
import { DB, type Db } from '../db/db.module.js';
import { batches, deliveryAttempts, messages } from '../db/schema.js';

export interface SubmitBatch {
  idempotencyKey: string;
  channel: Channel;
  messages: { recipient: string; payload: unknown }[];
}

// Postgres allows 65,535 parameters per statement, so 10k messages need several inserts.
const INSERT_CHUNK = 1_000;
const QUERY_CANCELED = '57014';

@Injectable()
export class BatchesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Saves the batch and all its messages in one transaction, or nothing at all.
   * It never talks to the queue: the worker's relay publishes saved messages (outbox pattern),
   * so a crash here can't leave a message saved but never scheduled.
   */
  async submit(tenantId: string, input: SubmitBatch): Promise<string> {
    const { idempotencyKey, channel } = input;
    const requestHash = createHash('sha256')
      .update(JSON.stringify([channel, input.messages]))
      .digest('hex');

    try {
      return await this.db.transaction(async (tx) => {
        await tx.execute(sql`set local statement_timeout = '10s'`);

        // If the same key is being saved right now, this waits for that transaction to end.
        const [created] = await tx
          .insert(batches)
          .values({ tenantId, idempotencyKey, requestHash, channel })
          .onConflictDoNothing({ target: [batches.tenantId, batches.idempotencyKey] })
          .returning({ id: batches.id });

        if (!created) {
          const [original] = await tx
            .select({ id: batches.id, requestHash: batches.requestHash })
            .from(batches)
            .where(and(eq(batches.tenantId, tenantId), eq(batches.idempotencyKey, idempotencyKey)));
          if (original!.requestHash !== requestHash) {
            throw new UnprocessableEntityException(
              'This idempotency key was already used with different contents',
            );
          }
          return original!.id;
        }

        const rows = input.messages.map((message, position) => ({
          batchId: created.id,
          position,
          recipient: message.recipient,
          payload: message.payload,
        }));
        for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
          await tx.insert(messages).values(rows.slice(i, i + INSERT_CHUNK));
        }
        return created.id;
      });
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if ((cause as { code?: string } | undefined)?.code === QUERY_CANCELED) {
        throw new ServiceUnavailableException('Saving the batch took too long, please retry');
      }
      throw error;
    }
  }

  async get(tenantId: string, batchId: string) {
    const [batch] = await this.db
      .select({ id: batches.id, channel: batches.channel, createdAt: batches.createdAt })
      .from(batches)
      .where(and(eq(batches.id, batchId), eq(batches.tenantId, tenantId)));
    // The same answer whether it doesn't exist or belongs to someone else.
    if (!batch) throw new NotFoundException('Batch not found');

    const rows = await this.db
      .select({ message: messages, attempt: deliveryAttempts })
      .from(messages)
      .leftJoin(deliveryAttempts, eq(deliveryAttempts.messageId, messages.id))
      .where(eq(messages.batchId, batchId))
      .orderBy(asc(messages.position), asc(deliveryAttempts.number));

    const progress = { pending: 0, processing: 0, delivered: 0, failed: 0 };
    const byId = new Map<string, ReturnType<typeof toMessageView>>();
    for (const { message, attempt } of rows) {
      let view = byId.get(message.id);
      if (!view) {
        view = toMessageView(message);
        byId.set(message.id, view);
        progress[message.status]++;
      }
      if (attempt) {
        const { messageId: _, ...details } = attempt;
        view.attempts.push(details);
      }
    }

    return {
      ...batch,
      complete: progress.pending + progress.processing === 0,
      progress: { total: byId.size, ...progress },
      messages: [...byId.values()],
    };
  }
}

function toMessageView(message: typeof messages.$inferSelect) {
  return {
    id: message.id,
    position: message.position,
    recipient: message.recipient,
    status: message.status,
    failure: message.failureCode && { code: message.failureCode, reason: message.failureReason },
    nextAttemptAt: message.status === 'pending' ? message.nextAttemptAt : null,
    attempts: [] as Omit<typeof deliveryAttempts.$inferSelect, 'messageId'>[],
  };
}
