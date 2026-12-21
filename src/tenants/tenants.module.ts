import { Body, Controller, Inject, Module, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../parse-body.js';
import { AdminGuard } from './auth.js';
import { TenantsService } from './tenants.service.js';

const createTenantSchema = z.object({ name: z.string().trim().min(1).max(200) });

@Controller('tenants')
export class TenantsController {
  constructor(@Inject(TenantsService) private readonly tenants: TenantsService) {}

  @Post()
  @UseGuards(AdminGuard)
  create(@Body() body: unknown) {
    return this.tenants.create(parseBody(createTenantSchema, body).name);
  }
}

@Module({
  controllers: [TenantsController],
  providers: [TenantsService],
  exports: [TenantsService],
})
export class TenantsModule {}
