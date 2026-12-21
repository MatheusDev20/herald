import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DB, type Db } from '../db/db.module.js';
import { tenants } from '../db/schema.js';

// A plain hash is enough here: the key is 256 random bits, not a guessable password.
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

@Injectable()
export class TenantsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** The API key is returned only here; Herald stores just its hash. */
  async create(name: string) {
    const apiKey = `herald_${randomBytes(32).toString('base64url')}`;
    const [tenant] = await this.db
      .insert(tenants)
      .values({ name, apiKeyHash: hashKey(apiKey) })
      .returning({ id: tenants.id, name: tenants.name });
    return { ...tenant!, apiKey };
  }

  async findIdByApiKey(apiKey: string): Promise<string | undefined> {
    const [tenant] = await this.db
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.apiKeyHash, hashKey(apiKey)));
    return tenant?.id;
  }
}
