import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CHANNELS } from '@herald/shared/channels';
import { parseBody } from '../parse-body.js';
import { TenantGuard, TenantId } from '../tenants/auth.js';
import { TenantsModule } from '../tenants/tenants.module.js';
import { BatchesService } from './batches.service.js';

const MAX_MESSAGES = 10_000;

// Postgres can't store NUL characters, in text or in jsonb.
const hasNul = (value: unknown) => JSON.stringify(value).includes('\\u0000');
const text = (max: number) =>
  z.string().min(1).max(max).refine((value) => !hasNul(value), 'must not contain NUL characters');

/** Only the request's shape. Channel rules are checked later, by the worker (FR-03, FR-04). */
const submitBatchSchema = z.object({
  idempotencyKey: text(255),
  channel: z.enum(CHANNELS),
  messages: z
    .array(
      z.object({
        recipient: text(1_000),
        payload: z
          .record(z.string(), z.unknown())
          .refine((value) => !hasNul(value), 'must not contain NUL characters'),
      }),
    )
    .min(1)
    .max(MAX_MESSAGES),
});

@Controller('batches')
@UseGuards(TenantGuard)
export class BatchesController {
  constructor(@Inject(BatchesService) private readonly batches: BatchesService) {}

  @Post()
  @HttpCode(202)
  async submit(@TenantId() tenantId: string, @Body() body: unknown) {
    const batchId = await this.batches.submit(tenantId, parseBody(submitBatchSchema, body));
    return { batchId, status: 'accepted' };
  }

  @Get(':id')
  get(@TenantId() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.batches.get(tenantId, id);
  }
}

@Module({
  imports: [TenantsModule],
  controllers: [BatchesController],
  providers: [BatchesService],
  exports: [BatchesService],
})
export class BatchesModule {}
