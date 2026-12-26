import { createHash, randomBytes } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { DB, type Db } from '@herald/shared/db/db.module';
import { sessions, tenants, users } from '@herald/shared/db/schema';
import { hashPassword, verifyPassword } from './password.js';

export const SESSION_DAYS = 7;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

// Checked when the email is unknown, so response time doesn't reveal which emails exist.
const dummyHash = hashPassword(randomBytes(16).toString('hex'));

@Injectable()
export class UsersService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async create(tenantId: string, email: string, password: string) {
    const [tenant] = await this.db
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.id, tenantId));
    if (!tenant) throw new NotFoundException('Tenant not found');

    const [user] = await this.db
      .insert(users)
      .values({ tenantId, email, passwordHash: await hashPassword(password) })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id, email: users.email });
    if (!user) throw new ConflictException('This email is already in use');
    return user;
  }

  /** Returns a new session token, or undefined if the email or password is wrong. */
  async signIn(email: string, password: string): Promise<string | undefined> {
    const [user] = await this.db.select().from(users).where(eq(users.email, email));
    const matches = await verifyPassword(password, user?.passwordHash ?? (await dummyHash));
    if (!user || !matches) return undefined;

    await this.db
      .delete(sessions)
      .where(and(eq(sessions.userId, user.id), lt(sessions.expiresAt, sql`now()`)));
    const token = randomBytes(32).toString('base64url');
    await this.db.insert(sessions).values({
      tokenHash: hashToken(token),
      userId: user.id,
      expiresAt: sql`now() + ${SESSION_DAYS} * interval '1 day'`,
    });
    return token;
  }

  async findBySession(token: string) {
    const [user] = await this.db
      .select({ email: users.email, tenantId: tenants.id, tenantName: tenants.name })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .innerJoin(tenants, eq(tenants.id, users.tenantId))
      .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, sql`now()`)));
    return user;
  }

  async signOut(token: string) {
    await this.db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  }
}
