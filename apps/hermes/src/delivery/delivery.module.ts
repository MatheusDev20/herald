import { Module } from '@nestjs/common';
import { EmailChannel } from '../channels/email-channel.js';
import { FakeChannel } from '../channels/fake-channel.js';
import { CONFIG, type Config } from '@herald/shared/config';
import { QueueModule } from '../queue/queue.module.js';
import { ADAPTERS, DeliveryWorker, type Adapters } from './delivery-worker.js';
import { MessageStore } from './message-store.js';

@Module({
  imports: [QueueModule],
  providers: [
    MessageStore,
    DeliveryWorker,
    {
      provide: ADAPTERS,
      inject: [CONFIG],
      useFactory: (config: Config): Adapters => ({
        fake: new FakeChannel(),
        email: new EmailChannel(config.SMTP_URL, config.EMAIL_FROM, config.SEND_TIMEOUT_MS),
      }),
    },
  ],
})
export class DeliveryModule {}
