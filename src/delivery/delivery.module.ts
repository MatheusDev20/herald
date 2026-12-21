import { Module } from '@nestjs/common';
import { FakeChannel } from '../channels/fake-channel.js';
import { QueueModule } from '../queue/queue.module.js';
import { ADAPTERS, DeliveryWorker, type Adapters } from './delivery-worker.js';
import { MessageStore } from './message-store.js';

@Module({
  imports: [QueueModule],
  providers: [
    MessageStore,
    DeliveryWorker,
    { provide: ADAPTERS, useFactory: (): Adapters => ({ fake: new FakeChannel() }) },
  ],
})
export class DeliveryModule {}
