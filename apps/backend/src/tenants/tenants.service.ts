import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { DB, type Db } from '@herald/shared/db/db.module';
import { apiKeys, tenants } from '@herald/shared/db/schema';

// A plain hash is enough here: the key is 256 random bits, not a guessable password.
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

const limitColumns = {
  maxProcessing: tenants.maxProcessing,
  maxUnfinished: tenants.maxUnfinished,
  maxWeekly: tenants.maxWeekly,
};
export type Limits = { [K in keyof typeof limitColumns]: number };

@Injectable()
export class TenantsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The API key is returned only here; Herald stores just its hash and a short hint. */
  async create(name: string) {
    const secret = randomBytes(32).toString('base64url');
    const apiKey = `herald_${secret}`;
    // 8 of 43 random characters: enough to recognize a key, useless for guessing it.
    const hint = `herald_${secret.slice(0, 4)}…${secret.slice(-4)}`;

    return this.db.transaction(async (tx) => {
      const [tenant] = await tx
        .insert(tenants)
        .values({ name })
        .returning({ id: tenants.id, name: tenants.name });
      await tx.insert(apiKeys).values({ tenantId: tenant!.id, keyHash: hashKey(apiKey), hint });
      return { ...tenant!, apiKey };
    });
  }

  async findIdByApiKey(apiKey: string): Promise<string | undefined> {
    const [key] = await this.db
      .select({ tenantId: apiKeys.tenantId })
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, hashKey(apiKey)));
    return key?.tenantId;
  }

  async getLimits(tenantId: string): Promise<Limits> {
    const [limits] = await this.db.select(limitColumns).from(tenants).where(eq(tenants.id, tenantId));
    if (!limits) throw new NotFoundException('Tenant not found');
    return limits;
  }

  /** Applies to the next claim and the next batch. Nothing already accepted is dropped. */
  async updateLimits(tenantId: string, changes: Partial<Limits>): Promise<Limits> {
    const [limits] = await this.db
      .update(tenants)
      .set(changes)
      .where(eq(tenants.id, tenantId))
      .returning(limitColumns);
    if (!limits) throw new NotFoundException('Tenant not found');
    return limits;
  }

  async listApiKeys(tenantId: string) {
    return this.db
      .select({ id: apiKeys.id, hint: apiKeys.hint, createdAt: apiKeys.createdAt })
      .from(apiKeys)
      .where(eq(apiKeys.tenantId, tenantId))
      .orderBy(desc(apiKeys.createdAt));
  }
}
