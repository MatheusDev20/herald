import { setTimeout as sleep } from 'node:timers/promises';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { Channel } from '@herald/shared/channels';
import type { ChannelAdapter } from '../channels/channel.js';
import { CONFIG, type Config } from '@herald/shared/config';
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue.js';
import { MessageStore, type AttemptResult, type ClaimedMessage } from './message-store.js';

export const ADAPTERS = Symbol('ADAPTERS');
export type Adapters = Record<Channel, ChannelAdapter>;

const RELAY_LIMIT = 500;

/** Publishes due messages, keeps up to WORKER_CONCURRENCY sends running, and recovers stuck messages. */
@Injectable()
export class DeliveryWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeliveryWorker.name);
  private readonly inFlight = new Set<Promise<void>>();
  private stopping = false;
  private loop?: Promise<void>;
  /** Only these are claimed. Messages for other channels are left for a worker that has them. */
  private get channels() {
    return Object.keys(this.adapters);
  }

  constructor(
    @Inject(MessageStore) private readonly store: MessageStore,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(ADAPTERS) private readonly adapters: Adapters,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  onApplicationBootstrap() {
    this.logger.log(`Sending channels: ${this.channels.join(', ')}`);
    this.loop = this.run();
  }

  /** Stops claiming and lets the sends already running finish. */
  async onModuleDestroy() {
    this.stopping = true;
    await this.loop;
    await Promise.all(this.inFlight);
  }

  private async run() {
    let nextRecovery = 0;
    while (!this.stopping) {
      try {
        if (Date.now() >= nextRecovery) {
          nextRecovery = Date.now() + this.config.STUCK_TIMEOUT_MS / 4;
          const recovered = await this.store.recoverStuck();
          if (recovered > 0) this.logger.warn(`Recovered ${recovered} stuck messages`);
        }

        const published = await this.store.publishDue(RELAY_LIMIT, this.channels, (ids) =>
          this.queue.publish(ids),
        );

        const free = this.config.WORKER_CONCURRENCY - this.inFlight.size;
        const jobs = await this.queue.receive(free);
        if (jobs.length > 0) {
          for (const message of await this.store.claim(
            jobs.map((job) => job.messageId),
            this.channels,
          )) {
            this.start(message);
          }
          // Safe before sending: the database now says `processing`, so a crash is recovered.
          await this.queue.ack(jobs);
        }

        if (this.inFlight.size >= this.config.WORKER_CONCURRENCY) {
          await Promise.race(this.inFlight);
        } else if (published === 0 && jobs.length < free) {
          await this.waitForWork();
        }
      } catch (error) {
        this.logger.error('Worker loop failed, trying again', error);
        await sleep(this.config.POLL_INTERVAL_MS);
      }
    }
  }

  /**
   * Until the next poll, or until a send finishes: that may free a slot for a tenant that was at
   * its limit, and waiting for the poll would cap it at `maxProcessing` messages per interval.
   */
  private async waitForWork() {
    const timer = new AbortController();
    const poll = sleep(this.config.POLL_INTERVAL_MS, undefined, { signal: timer.signal });
    await Promise.race([poll.catch(() => {}), ...this.inFlight]);
    timer.abort();
  }

  private start(message: ClaimedMessage) {
    const task = this.deliver(message)
      // Nothing is lost: the message stays in processing and is recovered as stuck.
      .catch((error) => this.logger.error(`Could not record the result of ${message.id}`, error))
      .finally(() => this.inFlight.delete(task));
    this.inFlight.add(task);
  }

  private async deliver(message: ClaimedMessage) {
    const result = await this.attempt(message);
    const recorded = await this.store.finish(message, result);
    if (!recorded) {
      this.logger.warn(`Ignored a late result for ${message.id}, attempt ${message.attempt}`);
    } else if (result.outcome !== 'delivered') {
      this.logger.warn(
        `Attempt ${message.attempt} of ${message.id}: ${result.outcome} (${result.reason})`,
      );
    }
  }

  private async attempt(message: ClaimedMessage): Promise<AttemptResult> {
    const timer = new AbortController();
    try {
      const adapter = this.adapters[message.channel as Channel];
      const invalid = adapter.validate(message);
      if (invalid !== undefined) return { outcome: 'invalid_message', reason: invalid };

      return await Promise.race([
        adapter.send(message),
        sleep(this.config.SEND_TIMEOUT_MS, undefined, { signal: timer.signal }).then(() => {
          throw new Error(`No answer from the provider in ${this.config.SEND_TIMEOUT_MS}ms`);
        }),
      ]);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { outcome: 'transient_failure', reason };
    } finally {
      timer.abort();
    }
  }
}
