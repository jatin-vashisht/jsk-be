import { redisConnection } from './queue';

describe('redisConnection (BullMQ options from REDIS_URL)', () => {
  it('reads host, port, database, credentials and TLS', () => {
    expect(redisConnection('redis://localhost:6379/1')).toEqual({ host: 'localhost', port: 6379, username: undefined, password: undefined, db: 1, tls: undefined, maxRetriesPerRequest: null });
    expect(redisConnection('rediss://app:p%40ss@cache.internal:6380/2')).toEqual({ host: 'cache.internal', port: 6380, username: 'app', password: 'p@ss', db: 2, tls: {}, maxRetriesPerRequest: null });
    expect(redisConnection('redis://redis')).toMatchObject({ host: 'redis', port: 6379, db: 0 });
  });
});
