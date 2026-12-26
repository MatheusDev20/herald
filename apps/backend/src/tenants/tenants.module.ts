import {
  Body,
  Controller,
  Inject,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../parse-body.js';
import { AdminGuard } from './auth.js';
import { TenantsService } from './tenants.service.js';

const createTenantSchema = z.object({ name: z.string().trim().min(1).max(200) });

const limit = z.number().int().min(1).max(1_000_000).optional();
const updateLimitsSchema = z
  .strictObject({ maxProcessing: limit, maxUnfinished: limit, maxWeekly: limit })
  .refine((limits) => Object.values(limits).some((value) => value !== undefined), 'nothing to change');

@Controller('tenants')
export class TenantsController {
  constructor(@Inject(TenantsService) private readonly tenants: TenantsService) {}

  @Post()
  @UseGuards(AdminGuard)
  create(@Body() body: unknown) {
    return this.tenants.create(parseBody(createTenantSchema, body).name);
  }

  @Patch(':id/limits')
  @UseGuards(AdminGuard)
  updateLimits(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.tenants.updateLimits(id, parseBody(updateLimitsSchema, body));
  }
}

@Module({
  controllers: [TenantsController],
  providers: [TenantsService],
  exports: [TenantsService],
})
export class TenantsModule {}
