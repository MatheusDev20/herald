import { Controller, Get, Inject, Module, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { CHANNELS } from '@herald/shared/channels';
import { messageStatus } from '@herald/shared/db/schema';
import { parseBody } from '../parse-body.js';
import { TenantId } from '../tenants/auth.js';
import { SessionGuard } from '../users/session.guard.js';
import { UsersModule } from '../users/users.module.js';
import { MessagesService } from './messages.service.js';

const countsSchema = z.object({ channel: z.enum(CHANNELS).optional() });

const listSchema = countsSchema.extend({
  status: z.enum(messageStatus.enumValues).optional(),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

@Controller('messages')
@UseGuards(SessionGuard)
export class MessagesController {
  constructor(@Inject(MessagesService) private readonly messages: MessagesService) {}

  @Get()
  list(@TenantId() tenantId: string, @Query() query: unknown) {
    return this.messages.list(tenantId, parseBody(listSchema, query));
  }

  @Get('counts')
  counts(@TenantId() tenantId: string, @Query() query: unknown) {
    return this.messages.countByStatus(tenantId, parseBody(countsSchema, query).channel);
  }

  @Get(':id')
  get(@TenantId() tenantId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.messages.get(tenantId, id);
  }
}

@Module({
  imports: [UsersModule],
  controllers: [MessagesController],
  providers: [MessagesService],
})
export class MessagesModule {}
