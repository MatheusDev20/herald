import {
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';
import type { TenantRequest } from '../tenants/auth.js';
import { UsersService } from './users.service.js';

export const SESSION_COOKIE = 'herald_session';

export type SessionUser = NonNullable<Awaited<ReturnType<UsersService['findBySession']>>>;
export type SessionRequest = TenantRequest & { user?: SessionUser };

export function sessionToken(request: Request): string | undefined {
  return new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([\\w-]+)`).exec(request.header('cookie') ?? '')?.[1];
}

/** People signed in to the web app. The tenant always comes from the user, never from the request. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<SessionRequest>();
    const token = sessionToken(request);
    const user = token && (await this.users.findBySession(token));
    if (!user) throw new UnauthorizedException();
    request.user = user;
    request.tenantId = user.tenantId;
    return true;
  }
}
