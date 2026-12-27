import { Global, Inject, Injectable, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { ENV, type Env } from '../config/env';
import * as schema from './schema';

export const PG_POOL = Symbol('PG_POOL');
export const DB = Symbol('DB');
export type Db = NodePgDatabase<typeof schema>;
/** A transaction handle has the same query API as the db. */
export type DbOrTx = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

export function createDb(pool: Pool): Db {
  return drizzle(pool, { schema, casing: 'snake_case' });
}

@Injectable()
class PoolCloser implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}
  async onApplicationShutdown() {
    await this.pool.end();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [ENV],
      useFactory: (env: Env) => {
        // Managed Postgres (Neon) drops idle connections when it suspends: give up on a stuck connect after 10 s,
        // recycle idle clients, keep TCP alive, and log (never crash on) an error from an idle client (SKIP-INFRA-5).
        const pool = new Pool({ connectionString: env.DATABASE_URL, max: env.DATABASE_POOL_MAX, application_name: 'jsk-be', connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000, keepAlive: true });
        pool.on('error', (e) => new Logger('PgPool').warn(`Idle database connection failed: ${e.message}`));
        return pool;
      },
    },
    { provide: DB, inject: [PG_POOL], useFactory: createDb },
    PoolCloser,
  ],
  exports: [PG_POOL, DB],
})
export class DbModule {}
