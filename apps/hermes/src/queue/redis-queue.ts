import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { VISIBILITY_TIMEOUT_MS, type Job, type JobQueue } from './job-queue.js';

const GROUP = 'workers';

/** A Redis stream with one consumer group: each entry goes to a single worker. */
export class RedisQueue implements JobQueue {
  private readonly consumer = randomUUID();

  private constructor(
    private readonly client: ReturnType<typeof newClient>,
    private readonly stream: string,
    private readonly visibilityMs: number,
  ) {}

  static async connect(url: string, stream = 'herald:jobs', visibilityMs = VISIBILITY_TIMEOUT_MS) {
    const client = newClient(url);
    client.on('error', (error: Error) => console.error('Redis:', error.message));
    await client.connect();
    const queue = new RedisQueue(client, stream, visibilityMs);
    await queue.createGroup();
    await queue.removeConsumers((c) => c.pending === 0 && c.idle > visibilityMs);
    return queue;
  }

  async publish(messageIds: string[]) {
    if (messageIds.length === 0) return;
    const multi = this.client.multi();
    for (const messageId of messageIds) multi.xAdd(this.stream, '*', { messageId });
    await multi.exec();
  }

  async receive(limit: number): Promise<Job[]> {
    try {
      // Jobs another worker received but never acked come first.
      const abandoned = await this.client.xAutoClaim(
        this.stream, GROUP, this.consumer, this.visibilityMs, '0-0', { COUNT: limit },
      );
      const jobs = toJobs(abandoned.messages);
      if (jobs.length >= limit) return jobs;

      const fresh = await this.client.xReadGroup(
        GROUP, this.consumer, { key: this.stream, id: '>' }, { COUNT: limit - jobs.length },
      );
      return [...jobs, ...toJobs(fresh?.[0]?.messages ?? [])];
    } catch (error) {
      // Redis restarted empty. The relay publishes the lost jobs again after REQUEUE_AFTER_MS.
      if (!(error instanceof Error && error.message.startsWith('NOGROUP'))) throw error;
      await this.createGroup();
      return [];
    }
  }

  async ack(jobs: Job[]) {
    if (jobs.length === 0) return;
    const ids = jobs.map((job) => job.receipt);
    await this.client.multi().xAck(this.stream, GROUP, ids).xDel(this.stream, ids).exec();
  }

  async close() {
    if (!this.client.isReady) return this.client.destroy();
    // Holding jobs means they weren't acked: keep the consumer, so XAUTOCLAIM can hand them on.
    await this.removeConsumers((c) => c.name === this.consumer && c.pending === 0);
    await this.client.close();
  }

  /**
   * Every worker joins the group as a new consumer, and Redis never forgets one. Removing a
   * consumer that holds no jobs is safe: if it was still alive, its next read recreates it.
   * One that holds jobs is kept, because removing it would drop them from the pending list.
   * On startup this clears workers that stopped without closing, once others claimed their jobs.
   */
  private async removeConsumers(
    shouldRemove: (consumer: { name: string; pending: number; idle: number }) => boolean,
  ) {
    const consumers = await this.client.xInfoConsumers(this.stream, GROUP);
    for (const consumer of consumers.filter(shouldRemove)) {
      await this.client.xGroupDelConsumer(this.stream, GROUP, consumer.name);
    }
  }

  private async createGroup() {
    try {
      await this.client.xGroupCreate(this.stream, GROUP, '0', { MKSTREAM: true });
    } catch (error) {
      if (!(error instanceof Error && error.message.startsWith('BUSYGROUP'))) throw error;
    }
  }
}

function newClient(url: string) {
  // Fail fast while disconnected, instead of holding commands (and our transaction) until it's back.
  return createClient({ url, disableOfflineQueue: true });
}

function toJobs(entries: unknown): Job[] {
  return (entries as ({ id: string; message: Record<string, string> } | null)[])
    .filter((entry) => entry !== null)
    .map((entry) => ({ receipt: entry.id, messageId: entry.message.messageId! }));
}
