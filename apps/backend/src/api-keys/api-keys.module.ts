import { Controller, Get, Inject, Module, UseGuards } from '@nestjs/common';
import { TenantId } from '../tenants/auth.js';
import { TenantsModule } from '../tenants/tenants.module.js';
import { TenantsService } from '../tenants/tenants.service.js';
import { SessionGuard } from '../users/session.guard.js';
import { UsersModule } from '../users/users.module.js';

@Controller('api-keys')
@UseGuards(SessionGuard)
export class ApiKeysController {
  constructor(@Inject(TenantsService) private readonly tenants: TenantsService) {}

  @Get()
  list(@TenantId() tenantId: string) {
    return this.tenants.listApiKeys(tenantId);
  }
}

@Module({ imports: [TenantsModule, UsersModule], controllers: [ApiKeysController] })
export class ApiKeysModule {}
