import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { CONFIG, type Config } from '@herald/shared/config';
import { DB, type Db } from '@herald/shared/db/db.module';
import { JOB_QUEUE, type JobQueue } from './job-queue.js';
import { PostgresQueue } from './postgres-queue.js';
import { RedisQueue } from './redis-queue.js';

@Module({
  providers: [
    {
      provide: JOB_QUEUE,
      inject: [CONFIG, DB],
      useFactory: async (config: Config, db: Db): Promise<JobQueue> => {
        switch (config.QUEUE) {
          case 'postgres':
            return new PostgresQueue(db);
          case 'redis':
            return RedisQueue.connect(config.REDIS_URL);
        }
      },
    },
  ],
  exports: [JOB_QUEUE],
})
export class QueueModule implements OnApplicationShutdown {
  constructor(@Inject(JOB_QUEUE) private readonly queue: JobQueue) {}

  async onApplicationShutdown() {
    await this.queue.close();
  }
}
