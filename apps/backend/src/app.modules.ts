import { Module } from '@nestjs/common';
import { ApiKeysModule } from './api-keys/api-keys.module.js';
import { BatchesModule } from './batches/batches.module.js';
import { DbModule } from './db/db.module.js';
import { DeliveryModule } from './delivery/delivery.module.js';
import { LimitsModule } from './limits/limits.module.js';
import { MessagesModule } from './messages/messages.module.js';
import { TenantsModule } from './tenants/tenants.module.js';
import { UsersModule } from './users/users.module.js';

// One codebase, two processes. They only communicate through the database.

@Module({
  imports: [
    DbModule,
    TenantsModule,
    UsersModule,
    ApiKeysModule,
    LimitsModule,
    BatchesModule,
    MessagesModule,
  ],
})
export class ApiModule {}

@Module({ imports: [DbModule, DeliveryModule] })
export class WorkerModule {}
