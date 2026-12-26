import { asc, inArray, lte, sql } from 'drizzle-orm';
import type { Db } from '@herald/shared/db/db.module';
import { queueJobs } from '@herald/shared/db/schema';
import { VISIBILITY_TIMEOUT_MS, type Job, type JobQueue } from './job-queue.js';

export class PostgresQueue implements JobQueue {
  constructor(
    private readonly db: Db,
    private readonly visibilityMs = VISIBILITY_TIMEOUT_MS,
  ) {}

  async publish(messageIds: string[]) {
    if (messageIds.length === 0) return;
    await this.db.insert(queueJobs).values(messageIds.map((messageId) => ({ messageId })));
  }

  async receive(limit: number): Promise<Job[]> {
    return this.db.transaction(async (tx) => {
      // SKIP LOCKED: jobs another worker is taking right now are ignored, not waited for.
      const visible = await tx
        .select({ id: queueJobs.id })
        .from(queueJobs)
        .where(lte(queueJobs.visibleAt, sql`now()`))
        .orderBy(asc(queueJobs.visibleAt))
        .limit(limit)
        .for('update', { skipLocked: true });
      if (visible.length === 0) return [];

      // Hide them instead of deleting, so they reappear if this worker dies before acking.
      const taken = await tx
        .update(queueJobs)
        .set({ visibleAt: sql`now() + ${this.visibilityMs} * interval '1 ms'` })
        .where(inArray(queueJobs.id, visible.map((job) => job.id)))
        .returning({ id: queueJobs.id, messageId: queueJobs.messageId });
      return taken.map((job) => ({ messageId: job.messageId, receipt: String(job.id) }));
    });
  }

  async ack(jobs: Job[]) {
    if (jobs.length === 0) return;
    await this.db
      .delete(queueJobs)
      .where(inArray(queueJobs.id, jobs.map((job) => BigInt(job.receipt))));
  }

  async close() {} // the database pool is closed by DbModule
}
