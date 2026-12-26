import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import type { Channel } from '@herald/shared/channels';
import { DB, type Db } from '@herald/shared/db/db.module';
import { batches, deliveryAttempts, messages, messageStatus } from '@herald/shared/db/schema';

export type MessageStatus = (typeof messageStatus.enumValues)[number];

const summaryColumns = {
  id: messages.id,
  batchId: messages.batchId,
  recipient: messages.recipient,
  channel: batches.channel,
  status: messages.status,
  attempts: messages.attempts,
  failureCode: messages.failureCode,
  submittedAt: batches.createdAt,
};

/** Read-only view of a tenant's messages across all its batches, for the web app. */
@Injectable()
export class MessagesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Newest batch first, in submitted order within a batch. `after` is the last message ID seen. */
  async list(
    tenantId: string,
    options: { status?: MessageStatus; channel?: Channel; after?: string; limit: number },
  ) {
    const { status, channel, after, limit } = options;
    // Comparing with the row itself, because a JS date would drop its microseconds.
    const afterCursor =
      after &&
      sql`(${batches.createdAt}, ${batches.id}, -${messages.position}) < (
        select b.created_at, b.id, -m.position
        from messages m join batches b on b.id = m.batch_id
        where m.id = ${after} and b.tenant_id = ${tenantId}
      )`;

    const rows = await this.db
      .select(summaryColumns)
      .from(messages)
      .innerJoin(batches, eq(batches.id, messages.batchId))
      .where(
        and(
          eq(batches.tenantId, tenantId),
          status && eq(messages.status, status),
          channel && eq(batches.channel, channel),
          afterCursor || undefined,
        ),
      )
      .orderBy(desc(batches.createdAt), desc(batches.id), asc(messages.position))
      .limit(limit + 1);

    const page = rows.slice(0, limit);
    return { messages: page, next: rows.length > limit ? page.at(-1)!.id : null };
  }

  async countByStatus(tenantId: string, channel?: Channel): Promise<Record<MessageStatus, number>> {
    const rows = await this.db
      .select({ status: messages.status, count: count() })
      .from(messages)
      .innerJoin(batches, eq(batches.id, messages.batchId))
      .where(and(eq(batches.tenantId, tenantId), channel && eq(batches.channel, channel)))
      .groupBy(messages.status);
    const counts = { pending: 0, processing: 0, delivered: 0, failed: 0 };
    for (const row of rows) counts[row.status] = row.count;
    return counts;
  }

  async get(tenantId: string, id: string) {
    const [message] = await this.db
      .select({
        ...summaryColumns,
        payload: messages.payload,
        failureReason: messages.failureReason,
        nextAttemptAt: messages.nextAttemptAt,
      })
      .from(messages)
      .innerJoin(batches, eq(batches.id, messages.batchId))
      .where(and(eq(messages.id, id), eq(batches.tenantId, tenantId)));
    if (!message) throw new NotFoundException('Message not found');

    const history = await this.db
      .select({
        number: deliveryAttempts.number,
        startedAt: deliveryAttempts.startedAt,
        finishedAt: deliveryAttempts.finishedAt,
        outcome: deliveryAttempts.outcome,
        reason: deliveryAttempts.reason,
      })
      .from(deliveryAttempts)
      .where(eq(deliveryAttempts.messageId, id))
      .orderBy(asc(deliveryAttempts.number));
    return {
      ...message,
      nextAttemptAt: message.status === 'pending' ? message.nextAttemptAt : null,
      history,
    };
  }
}
