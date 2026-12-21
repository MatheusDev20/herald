import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { CONFIG, loadConfig, type Config } from '../config.js';

export const DB = Symbol('DB');
const POOL = Symbol('POOL');

export type Db = NodePgDatabase;

@Global()
@Module({
  providers: [
    { provide: CONFIG, useFactory: loadConfig },
    {
      provide: POOL,
      inject: [CONFIG],
      useFactory: (config: Config) => {
        const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
        // Without a listener, losing an idle connection would crash the process.
        pool.on('error', (error) => console.error('Idle database connection lost:', error.message));
        return pool;
      },
    },
    { provide: DB, inject: [POOL], useFactory: (pool: pg.Pool) => drizzle(pool) },
  ],
  exports: [CONFIG, DB],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private readonly pool: pg.Pool) {}

  async onApplicationShutdown() {
    await this.pool.end();
  }
}
