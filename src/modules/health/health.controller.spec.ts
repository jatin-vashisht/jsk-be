import type { Response } from 'express';
import type { Redis } from 'ioredis';
import type { Db } from '../../db/db.module';
import { HealthController } from './health.controller';

function controller(dbOk: boolean, redisReply: string | Error) {
  const db = { execute: () => (dbOk ? Promise.resolve({ rows: [] }) : Promise.reject(new Error('ECONNREFUSED'))) } as unknown as Db;
  const redis = { ping: () => (redisReply instanceof Error ? Promise.reject(redisReply) : Promise.resolve(redisReply)) } as unknown as Redis;
  return new HealthController(db, redis);
}

function res() {
  const r = { statusCode: 200, status: (s: number) => ((r.statusCode = s), r) };
  return r;
}

describe('HealthController (failure paths)', () => {
  it('reports 503 "degraded" when the database is down', async () => {
    const r = res();
    expect(await controller(false, 'PONG').check(r as unknown as Response)).toEqual({ status: 'degraded', checks: { database: 'down', redis: 'up' } });
    expect(r.statusCode).toBe(503);
  });

  it('reports Redis down on an error or an unexpected reply', async () => {
    expect((await controller(true, new Error('timeout')).check(res() as unknown as Response)).checks.redis).toBe('down');
    expect((await controller(true, 'LOADING').check(res() as unknown as Response)).checks.redis).toBe('down');
  });
});
