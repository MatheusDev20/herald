import { Module } from '@nestjs/common';
import { BatchesModule } from './batches/batches.module.js';
import { DbModule } from './db/db.module.js';
import { DeliveryModule } from './delivery/delivery.module.js';
import { TenantsModule } from './tenants/tenants.module.js';

// One codebase, two processes. They only communicate through the database.

@Module({ imports: [DbModule, TenantsModule, BatchesModule] })
export class ApiModule {}

@Module({ imports: [DbModule, DeliveryModule] })
export class WorkerModule {}
