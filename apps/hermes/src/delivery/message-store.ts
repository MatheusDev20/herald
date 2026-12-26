import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { OutgoingMessage, SendResult } from '../channels/channel.js';
import { CONFIG, type Config } from '@herald/shared/config';
import { DB, type Db } from '@herald/shared/db/db.module';
import { deliveryAttempts, messages } from '@herald/shared/db/schema';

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
   *
   * Each tenant gets only as many messages in the queue as it may process, so one tenant's burst
   * waits here, in Postgres, and not in the queue in front of everyone else. Two relays running at
   * once can publish more than that; `claim` is what enforces the limit.
   */
  async publishDue(
    limit: number,
    channels: readonly string[],
    publish: (ids: string[]) => Promise<void>,
  ): Promise<number> {
    const requeueBefore = msAgo(this.config.REQUEUE_AFTER_MS);
    return this.db.transaction(async (tx) => {
      const due = await tx.execute<{ id: string }>(sql`
        select due.id
        from tenants t
        left join (
          select tenant_id, count(*) as count
          from (
            select tenant_id from messages where status = 'processing'
            union all
            select tenant_id from messages
            where status = 'pending' and enqueued_at is not null and enqueued_at >= ${requeueBefore}
          ) taken
          group by tenant_id
        ) busy on busy.tenant_id = t.id
        cross join lateral (
          select m.id, m.next_attempt_at
          from messages m
          join batches b on b.id = m.batch_id
          where m.tenant_id = t.id
            and b.channel in ${[...channels]}
            and m.status = 'pending'
            and m.next_attempt_at <= now()
            -- Queued long ago but still pending: the queue may have lost it.
            and (m.enqueued_at is null or m.enqueued_at < ${requeueBefore})
          order by m.next_attempt_at
          limit greatest(t.max_processing - coalesce(busy.count, 0), 0)
          for update of m skip locked
        ) due
        order by due.next_attempt_at
        limit ${limit}`);
      if (due.rows.length === 0) return 0;

      const ids = due.rows.map((row) => row.id);
      await publish(ids);
      await tx.update(messages).set({ enqueuedAt: sql`now()` }).where(inArray(messages.id, ids));
      return ids.length;
    });
  }

  /**
   * pending → processing. Returns only the messages this call moved, so when the queue delivers
   * an ID twice, just one worker gets to send it.
   *
   * It leaves two kinds of messages pending, and un-queues them so the relay publishes them again:
   *   - over the tenant's `max_processing`: once the tenant has room
   *   - for a channel not in `channels` (the ones the calling worker can send): for a worker that
   *     can, e.g. a newer one during a deploy
   */
  async claim(ids: string[], channels: readonly string[]): Promise<ClaimedMessage[]> {
    if (ids.length === 0) return [];
    return this.db.transaction(async (tx) => {
      // Workers claiming for the same tenant take turns, or both could take its last free slot.
      // The count below must be a separate statement, to see what the previous one committed.
      await tx.execute(sql`
        select id from tenants
        where id in (select tenant_id from messages where id in ${ids})
        order by id
        for no key update`);

      const { rows: claimed } = await tx.execute<ClaimedMessage & Record<string, unknown>>(sql`
        with candidates as (
          select m.id, m.tenant_id, b.channel,
            row_number() over (partition by m.tenant_id order by m.next_attempt_at, m.id) as rank
          from messages m
          join batches b on b.id = m.batch_id
          where m.id in ${ids}
            and b.channel in ${[...channels]}
            and m.status = 'pending'
            and m.next_attempt_at <= now()
        ), busy as (
          select tenant_id, count(*) as count from messages where status = 'processing' group by tenant_id
        )
        update messages m
        set status = 'processing', attempts = m.attempts + 1, claimed_at = now()
        from candidates c
        join tenants t on t.id = c.tenant_id
        left join busy on busy.tenant_id = c.tenant_id
        where m.id = c.id
          and c.rank <= t.max_processing - coalesce(busy.count, 0)
          and m.status = 'pending'
          and m.next_attempt_at <= now()
        returning m.id, m.recipient, m.payload, m.attempts as attempt, c.channel`);

      if (claimed.length > 0) {
        await tx
          .insert(deliveryAttempts)
          .values(claimed.map((message) => ({ messageId: message.id, number: message.attempt })));
      }
      if (claimed.length < ids.length) {
        await tx
          .update(messages)
          .set({ enqueuedAt: null })
          .where(and(inArray(messages.id, ids), eq(messages.status, 'pending')));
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
