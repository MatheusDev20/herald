import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { OutgoingMessage, SendResult } from '../channels/channel.js';
import { CONFIG, type Config } from '../config.js';
import { DB, type Db } from '../db/db.module.js';
import { batches, deliveryAttempts, messages } from '../db/schema.js';

export type ClaimedMessage = OutgoingMessage & { channel: string };
export type AttemptResult =
  | SendResult
  | { outcome: 'invalid_message'; reason: string }
  | { outcome: 'lost'; reason: string };

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const msAgo = (ms: number) => sql`now() - ${ms} * interval '1 ms'`;

/**
 * The only place that changes a message's status, whatever queue is plugged in.
 * All times come from the database clock, so workers don't need synchronized clocks.
 */
@Injectable()
export class MessageStore {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /**
   * The outbox relay: hands due messages to the queue, then marks them as queued.
   * If `publish` fails nothing is marked. If we crash in between they're published twice,
   * which `claim` tolerates.
   */
  async publishDue(limit: number, publish: (ids: string[]) => Promise<void>): Promise<number> {
    return this.db.transaction(async (tx) => {
      const due = await tx
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.status, 'pending'),
            lte(messages.nextAttemptAt, sql`now()`),
            // Queued long ago but still pending: the queue may have lost it.
            or(
              isNull(messages.enqueuedAt),
              lt(messages.enqueuedAt, msAgo(this.config.REQUEUE_AFTER_MS)),
            ),
          ),
        )
        .orderBy(asc(messages.nextAttemptAt))
        .limit(limit)
        .for('update', { skipLocked: true });
      if (due.length === 0) return 0;

      const ids = due.map((row) => row.id);
      await publish(ids);
      await tx.update(messages).set({ enqueuedAt: sql`now()` }).where(inArray(messages.id, ids));
      return ids.length;
    });
  }

  /**
   * pending → processing. Returns only the messages this call moved, so when the queue delivers
   * an ID twice, just one worker gets to send it.
   *
   * Only messages for `channels` (the ones the calling worker can send) are claimed. The rest stay
   * pending for a worker that can, e.g. a newer one during a deploy, and are published again after
   * REQUEUE_AFTER_MS.
   */
  async claim(ids: string[], channels: readonly string[]): Promise<ClaimedMessage[]> {
    return this.db.transaction(async (tx) => {
      const claimed = await tx
        .update(messages)
        .set({
          status: 'processing',
          attempts: sql`${messages.attempts} + 1`,
          claimedAt: sql`now()`,
        })
        .from(batches)
        .where(
          and(
            eq(batches.id, messages.batchId),
            inArray(messages.id, ids),
            inArray(batches.channel, [...channels]),
            eq(messages.status, 'pending'),
            lte(messages.nextAttemptAt, sql`now()`),
          ),
        )
        .returning({
          id: messages.id,
          recipient: messages.recipient,
          payload: messages.payload,
          attempt: messages.attempts,
          channel: batches.channel,
        });
      if (claimed.length > 0) {
        await tx
          .insert(deliveryAttempts)
          .values(claimed.map((message) => ({ messageId: message.id, number: message.attempt })));
      }
      return claimed;
    });
  }

  /** Returns false if this attempt was already given up on, in which case nothing changes. */
  async finish(message: { id: string; attempt: number }, result: AttemptResult) {
    return this.db.transaction((tx) => this.finishIn(tx, message, result));
  }

  /** Ends attempts whose worker disappeared. Whether they were sent is unknown, so they're retried. */
  async recoverStuck(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const stuck = await tx
        .select({ id: messages.id, attempt: messages.attempts })
        .from(messages)
        .where(
          and(
            eq(messages.status, 'processing'),
            lt(messages.claimedAt, msAgo(this.config.STUCK_TIMEOUT_MS)),
          ),
        )
        .limit(500)
        .for('update', { skipLocked: true });
      for (const message of stuck) {
        await this.finishIn(tx, message, {
          outcome: 'lost',
          reason: 'The worker stopped before reporting a result',
        });
      }
      return stuck.length;
    });
  }

  private async finishIn(
    tx: Tx,
    message: { id: string; attempt: number },
    result: AttemptResult,
  ): Promise<boolean> {
    // Matching the attempt number stops a slow worker from overwriting a newer attempt.
    const updated = await tx
      .update(messages)
      .set({ claimedAt: null, ...this.nextState(message.attempt, result) })
      .where(
        and(
          eq(messages.id, message.id),
          eq(messages.status, 'processing'),
          eq(messages.attempts, message.attempt),
        ),
      )
      .returning({ id: messages.id });
    if (updated.length === 0) return false;

    await tx
      .update(deliveryAttempts)
      .set({
        finishedAt: sql`now()`,
        outcome: result.outcome,
        reason: 'reason' in result ? result.reason : null,
      })
      .where(
        and(
          eq(deliveryAttempts.messageId, message.id),
          eq(deliveryAttempts.number, message.attempt),
        ),
      );
    return true;
  }

  /** The state machine from docs/characteristics.md, Q3. */
  private nextState(attempt: number, result: AttemptResult) {
    switch (result.outcome) {
      case 'delivered':
        return { status: 'delivered' as const };
      case 'invalid_message':
      case 'permanent_failure':
        return {
          status: 'failed' as const,
          failureCode: result.outcome,
          failureReason: result.reason,
        };
      case 'transient_failure':
      case 'lost': {
        const delay = this.config.RETRY_DELAYS_MS[attempt - 1];
        if (delay === undefined) {
          return {
            status: 'failed' as const,
            failureCode: 'retries_exhausted' as const,
            failureReason: result.reason,
          };
        }
        return {
          status: 'pending' as const,
          enqueuedAt: null, // the relay publishes it again once the backoff is over
          nextAttemptAt: sql`now() + ${delay} * interval '1 ms'`,
        };
      }
    }
  }
}
