import { DEV_FIELD_KEY, parseEnv } from './env';

const PROD_KEY = Buffer.alloc(32, 7).toString('base64');

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379/0',
};

describe('parseEnv', () => {
  it('applies safe defaults for local development', () => {
    const env = parseEnv(base);
    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(4000);
    expect(env.APP_TIMEZONE).toBe('Asia/Kolkata');
    expect(env.OTP_PROVIDER).toBe('mock');
    expect(env.OTP_MOCK_CODE).toBe('123456');
    expect(env.SESSION_IDLE_MINUTES).toBe(30);
    expect(env.COOKIE_SECURE).toBe(false);
  });

  it('parses numbers, booleans and comma lists from strings', () => {
    const env = parseEnv({ ...base, PORT: '5000', COOKIE_SECURE: 'false', SWAGGER_ENABLED: 'true', CORS_ORIGINS: 'http://a.test, http://b.test' });
    expect(env.PORT).toBe(5000);
    expect(env.SWAGGER_ENABLED).toBe(true);
    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'http://b.test']);
  });

  it('treats blank values as "not set" so defaults still apply', () => {
    const env = parseEnv({ ...base, PORT: '', SMTP_USER: '' });
    expect(env.PORT).toBe(4000);
    expect(env.SMTP_USER).toBe('');
  });

  it('rejects a missing database URL with a readable message', () => {
    expect(() => parseEnv({ REDIS_URL: base.REDIS_URL })).toThrow(/DATABASE_URL/);
  });

  it('refuses the mock OTP provider in production', () => {
    expect(() => parseEnv({ ...base, NODE_ENV: 'production', COOKIE_SECURE: 'true', OTP_PROVIDER: 'mock' })).toThrow(/OTP_PROVIDER/);
  });

  it('requires secure cookies in production', () => {
    expect(() => parseEnv({ ...base, NODE_ENV: 'production', OTP_PROVIDER: 'email', COOKIE_SECURE: 'false' })).toThrow(/COOKIE_SECURE/);
  });

  it('accepts a production configuration that uses email OTP over HTTPS', () => {
    const env = parseEnv({ ...base, NODE_ENV: 'production', OTP_PROVIDER: 'email', COOKIE_SECURE: 'true', SMTP_HOST: 'smtp-relay.brevo.com', SMTP_PORT: '587', FIELD_ENCRYPTION_KEY: PROD_KEY, STORAGE_DRIVER: 's3', S3_BUCKET: 'jsk-crm-prod-files' });
    expect(env.OTP_PROVIDER).toBe('email');
    expect(env.SMTP_PORT).toBe(587);
    expect(env).toMatchObject({ STORAGE_DRIVER: 's3', S3_BUCKET: 'jsk-crm-prod-files', S3_REGION: 'ap-south-1', S3_FORCE_PATH_STYLE: false });
    expect([env.S3_ENDPOINT, env.S3_ACCESS_KEY_ID]).toEqual([undefined, undefined]); // AWS endpoint, instance role
  });

  it('file storage: S3 needs a bucket, keys come in pairs (or none: the EC2 role), and a local folder is refused in production', () => {
    const prod = { ...base, NODE_ENV: 'production', OTP_PROVIDER: 'email', COOKIE_SECURE: 'true', FIELD_ENCRYPTION_KEY: PROD_KEY };
    expect(() => parseEnv({ ...base, STORAGE_DRIVER: 's3' })).toThrow(/S3_BUCKET: is required when STORAGE_DRIVER=s3/);
    expect(() => parseEnv({ ...base, STORAGE_DRIVER: 's3', S3_BUCKET: 'Bad_Bucket' })).toThrow(/S3_BUCKET/);
    expect(() => parseEnv({ ...base, STORAGE_DRIVER: 's3', S3_BUCKET: 'jsk-files', S3_ACCESS_KEY_ID: 'AKIA…' })).toThrow(/S3_SECRET_ACCESS_KEY/);
    expect(() => parseEnv({ ...prod, STORAGE_DRIVER: 'local' })).toThrow(/STORAGE_DRIVER: local file storage is for development/);
    expect(parseEnv(base)).toMatchObject({ STORAGE_DRIVER: 'local', STORAGE_LOCAL_DIR: './storage' });
    expect(parseEnv({ ...base, STORAGE_DRIVER: 's3', S3_BUCKET: 'jsk-crm-dev-files', S3_ENDPOINT: 'http://localhost:9090', S3_FORCE_PATH_STYLE: 'true', S3_ACCESS_KEY_ID: 'local', S3_SECRET_ACCESS_KEY: 'local' })).toMatchObject({ S3_FORCE_PATH_STYLE: true, S3_ENDPOINT: 'http://localhost:9090' });
  });

  it('rejects an OTP mock code that is not 6 digits', () => {
    expect(() => parseEnv({ ...base, OTP_MOCK_CODE: '12ab' })).toThrow(/OTP_MOCK_CODE/);
  });

  it('uses a public development encryption key locally but refuses it in production', () => {
    expect(parseEnv(base).FIELD_ENCRYPTION_KEY).toBe(DEV_FIELD_KEY);
    expect(() => parseEnv({ ...base, NODE_ENV: 'production', OTP_PROVIDER: 'email', COOKIE_SECURE: 'true' })).toThrow(/FIELD_ENCRYPTION_KEY/);
  });

  it('rejects an encryption key that is not 32 bytes', () => {
    expect(() => parseEnv({ ...base, FIELD_ENCRYPTION_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/FIELD_ENCRYPTION_KEY/);
  });
});
