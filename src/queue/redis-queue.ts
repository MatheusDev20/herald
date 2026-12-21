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
    if (this.client.isReady) await this.client.close();
    else this.client.destroy();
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
