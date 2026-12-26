import { Module } from '@nestjs/common';
import { ApiKeysModule } from './api-keys/api-keys.module.js';
import { BatchesModule } from './batches/batches.module.js';
import { DbModule } from '@herald/shared/db/db.module';
import { LimitsModule } from './limits/limits.module.js';
import { MessagesModule } from './messages/messages.module.js';
import { TenantsModule } from './tenants/tenants.module.js';
import { UsersModule } from './users/users.module.js';

// The workers (apps/hermes, apps/iris) are separate apps. They only meet the API in the database.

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
