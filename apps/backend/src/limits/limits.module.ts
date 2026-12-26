import { Controller, Get, Inject, Module, UseGuards } from '@nestjs/common';
import { BatchesModule } from '../batches/batches.module.js';
import { BatchesService } from '../batches/batches.service.js';
import { TenantId } from '../tenants/auth.js';
import { TenantsModule } from '../tenants/tenants.module.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { SessionGuard } from '../users/session.guard.js';
import { UsersModule } from '../users/users.module.js';

/** Read-only for tenants. The operator changes them with PATCH /tenants/:id/limits. */
@Controller('limits')
@UseGuards(SessionGuard)
export class LimitsController {
  constructor(
    @Inject(TenantsService) private readonly tenants: TenantsService,
    @Inject(BatchesService) private readonly batches: BatchesService,
  ) {}

  @Get()
  async get(@TenantId() tenantId: string) {
    const [limits, week] = await Promise.all([
      this.tenants.getLimits(tenantId),
      this.batches.weeklyUsage(tenantId),
    ]);
    return { ...limits, ...week };
  }
}

@Module({ imports: [TenantsModule, UsersModule, BatchesModule], controllers: [LimitsController] })
export class LimitsModule {}
