import { DbModule } from '@herald/shared/db/db.module';
import { Module } from '@nestjs/common';
import { DeliveryModule } from './delivery/delivery.module.js';

@Module({ imports: [DbModule, DeliveryModule] })
export class WorkerModule {}
