export interface Job {
  messageId: string;
  /** Identifies this delivery to the queue that produced it. Opaque to everyone else. */
  receipt: string;
}

export const JOB_QUEUE = Symbol('JOB_QUEUE');

/** A received job that isn't acked within this time is given to someone else. */
export const VISIBILITY_TIMEOUT_MS = 30_000;

/**
 * The port between Herald and a queue or broker. It carries only message IDs; state, retries
 * and backoff live in Postgres. That keeps adapters small, and means they:
 *   - may deliver a job twice, or out of order (claiming in Postgres makes that harmless)
 *   - must redeliver a job that was received but never acked
 *   - don't need delayed delivery (IDs are published only when they're due)
 *
 * To add one: implement this, add it to queue.module.ts and config.ts, and run it through
 * test/job-queue.test.ts.
 */
export interface JobQueue {
  publish(messageIds: string[]): Promise<void>;
  /** Up to `limit` jobs, without waiting for more to arrive. */
  receive(limit: number): Promise<Job[]>;
  ack(jobs: Job[]): Promise<void>;
  close(): Promise<void>;
}
