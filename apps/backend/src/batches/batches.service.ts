import { createHash } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, count, eq, gte, ne, sql } from 'drizzle-orm';
import type { Channel } from '@herald/shared/channels';
import { DB, type Db } from '@herald/shared/db/db.module';
import { batches, deliveryAttempts, messages, tenants } from '@herald/shared/db/schema';

export interface SubmitBatch {
  idempotencyKey: string;
  channel: Channel;
  messages: { recipient: string; payload: unknown }[];
}

// Postgres allows 65,535 parameters per statement, so 10k messages need several inserts.
const INSERT_CHUNK = 1_000;
const QUERY_CANCELED = '57014';

// Weeks start on Monday 00:00 UTC, by the database clock.
const weekStartUtc = sql`date_trunc('week', now() at time zone 'UTC')`;
const weekStart = sql`(${weekStartUtc} at time zone 'UTC')`;
const weekEnd = sql`((${weekStartUtc} + interval '7 days') at time zone 'UTC')`;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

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

        // After the idempotency check: resending an accepted batch works even over the limit.
        // This first check just avoids saving a batch that clearly doesn't fit.
        const adding = input.messages.length;
        await this.checkLimits(tx, tenantId, created.id, adding);

        const rows = input.messages.map((message, position) => ({
          batchId: created.id,
          tenantId,
          position,
          recipient: message.recipient,
          payload: message.payload,
        }));
        for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
          await tx.insert(messages).values(rows.slice(i, i + INSERT_CHUNK));
        }

        // Batches saved at the same time can't see each other, and could exceed the limit together.
        // So they take turns from here to the commit, and check again. Not a lock on the tenant's
        // row: workers lock that to claim, and would wait for us.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${tenantId}, 0))`);
        await this.checkLimits(tx, tenantId, created.id, adding);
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

  /**
   * Messages accepted since Monday 00:00 UTC, whatever became of them. Retries don't count again.
   * `weekEndsAt` is when the count goes back to zero.
   */
  async weeklyUsage(tenantId: string, db: Db | Tx = this.db, exceptBatchId?: string) {
    const [week] = await db
      .select({ accepted: count(), endsAt: sql`${weekEnd}`.mapWith(batches.createdAt) })
      .from(messages)
      .innerJoin(batches, eq(batches.id, messages.batchId))
      .where(
        and(
          eq(batches.tenantId, tenantId),
          gte(batches.createdAt, weekStart),
          exceptBatchId ? ne(batches.id, exceptBatchId) : undefined,
        ),
      );
    return { acceptedThisWeek: week!.accepted, weekEndsAt: week!.endsAt as Date };
  }

  /** Throws if the tenant's other messages leave no room for this batch. */
  private async checkLimits(tx: Tx, tenantId: string, batchId: string, adding: number) {
    const others = sql`tenant_id = ${tenantId} and batch_id <> ${batchId}`;
    // Two counts, because each status has its own partial index.
    const [usage] = await tx
      .select({
        max: tenants.maxUnfinished,
        maxWeekly: tenants.maxWeekly,
        unfinished: sql<number>`(
          (select count(*) from messages where ${others} and status = 'pending')
          + (select count(*) from messages where ${others} and status = 'processing')
        )::int`,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    const { max, maxWeekly, unfinished } = usage!;

    if (adding > maxWeekly) {
      throw new UnprocessableEntityException(
        `This batch has ${adding} messages, more than your limit of ${maxWeekly} messages per week`,
      );
    }
    const { acceptedThisWeek, weekEndsAt } = await this.weeklyUsage(tenantId, tx, batchId);
    if (acceptedThisWeek + adding > maxWeekly) {
      throw new HttpException(
        `This batch would exceed your limit of ${maxWeekly} messages per week: you have sent ${acceptedThisWeek}, and it adds ${adding}. The limit resets at ${weekEndsAt.toISOString()}`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (adding > max) {
      throw new UnprocessableEntityException(
        `This batch has ${adding} messages, more than your limit of ${max} unfinished messages. Split it into smaller batches`,
      );
    }
    if (unfinished + adding > max) {
      throw new HttpException(
        `This batch would exceed your limit of ${max} unfinished messages: you have ${unfinished}, and it adds ${adding}. Retry once some are delivered or failed`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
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
