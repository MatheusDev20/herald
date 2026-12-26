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
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { z } from 'zod';
import { CONFIG, type Config } from '@herald/shared/config';
import { parseBody } from '../parse-body.js';
import { AdminGuard } from '../tenants/auth.js';
import { SESSION_COOKIE, SessionGuard, sessionToken, type SessionRequest } from './session.guard.js';
import { SESSION_DAYS, UsersService } from './users.service.js';

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const createUserSchema = z.object({ email, password: z.string().min(8).max(200) });
const signInSchema = z.object({ email, password: z.string().max(200) });

@Controller('tenants/:tenantId/users')
@UseGuards(AdminGuard)
export class UsersController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Post()
  create(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Body() body: unknown) {
    const input = parseBody(createUserSchema, body);
    return this.users.create(tenantId, input.email, input.password);
  }
}

@Controller('auth')
export class AuthController {
  private readonly cookie: CookieOptions;

  constructor(
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(CONFIG) config: Config,
  ) {
    // httpOnly: page scripts can't read it. sameSite: other sites can't make requests with it.
    this.cookie = { httpOnly: true, sameSite: 'strict', secure: config.COOKIE_SECURE, path: '/' };
  }

  @Post('login')
  @HttpCode(204)
  async signIn(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const input = parseBody(signInSchema, body);
    const token = await this.users.signIn(input.email, input.password);
    if (!token) throw new UnauthorizedException('Wrong email or password');
    response.cookie(SESSION_COOKIE, token, { ...this.cookie, maxAge: SESSION_DAYS * 86_400_000 });
  }

  @Post('logout')
  @HttpCode(204)
  async signOut(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const token = sessionToken(request);
    if (token) await this.users.signOut(token);
    response.clearCookie(SESSION_COOKIE, this.cookie);
  }

  @Get('me')
  @UseGuards(SessionGuard)
  me(@Req() request: SessionRequest) {
    const { email, tenantName } = request.user!;
    return { email, tenantName };
  }
}

@Module({
  controllers: [UsersController, AuthController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
