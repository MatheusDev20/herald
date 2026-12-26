import { createHash, timingSafeEqual } from 'node:crypto';
import {
  createParamDecorator,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';
import { CONFIG, type Config } from '@herald/shared/config';
import { TenantsService } from './tenants.service.js';

export type TenantRequest = Request & { tenantId?: string };

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Operators: `X-Admin-Key: <ADMIN_KEY>` */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  canActivate(context: ExecutionContext) {
    const key = context.switchToHttp().getRequest<Request>().header('x-admin-key') ?? '';
    if (!timingSafeEqual(digest(key), digest(this.config.ADMIN_KEY))) {
      throw new UnauthorizedException();
    }
    return true;
  }
}

/** Tenants: `Authorization: Bearer <api key>` */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(@Inject(TenantsService) private readonly tenants: TenantsService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<TenantRequest>();
    const apiKey = /^Bearer (.+)$/i.exec(request.header('authorization') ?? '')?.[1];
    const tenantId = apiKey && (await this.tenants.findIdByApiKey(apiKey));
    if (!tenantId) throw new UnauthorizedException();
    request.tenantId = tenantId;
    return true;
  }
}

/** The authenticated tenant. Only usable behind TenantGuard or SessionGuard. */
export const TenantId = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { tenantId } = context.switchToHttp().getRequest<TenantRequest>();
  if (!tenantId) throw new Error('@TenantId() used without a guard that sets it');
  return tenantId;
});
