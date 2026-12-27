import { config } from 'dotenv';

/** Idempotent: safe to call from global setup and again in every worker. */
export function applyTestEnv() {
  const fromFile = config({ quiet: true }).parsed ?? {};
  const testDb = fromFile.TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
  if (!testDb) throw new Error('TEST_DATABASE_URL is missing in .env');
  if (fromFile.DATABASE_URL && testDb === fromFile.DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL must point at a different database than DATABASE_URL (tests wipe it)');
  }
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: testDb,
    REDIS_URL: fromFile.TEST_REDIS_URL ?? process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/1',
    OTP_PROVIDER: 'mock',
    OTP_MOCK_CODE: '123456',
    LOG_LEVEL: 'silent',
    SWAGGER_ENABLED: 'false',
    COOKIE_SECURE: 'false',
    // Tests run jobs by calling the services; no background worker inside the test app.
    WORKER_ENABLED: 'false',
    SIGN_IN_LIMIT_PER_15_MIN: '100000', // tests sign in hundreds of times from 127.0.0.1 (the limit itself: sign-in-limit.spec.ts)
    QUEUE_PREFIX: 'jsk-test',
    // Files go to a throw-away folder in tests (files.test.ts also runs the S3 driver against S3Mock).
    STORAGE_DRIVER: 'local',
    STORAGE_LOCAL_DIR: `${process.env.TEMP ?? process.env.TMPDIR ?? '/tmp'}/jsk-test-storage`,
  });
}
