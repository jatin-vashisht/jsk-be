import { z } from 'zod';

/**
 * Every setting the backend reads. Values come from `.env` (local) or the server's environment
 * (production). Switching infrastructure = changing these values; the code never hard-codes hosts.
 */
/** Development-only key (committed on purpose so `cp .env.example .env` just works). */
export const DEV_FIELD_KEY = 'ZGV2LW9ubHktZmllbGQta2V5LWRvLW5vdC11c2UhISE=';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');
const int = (def: number, min = 0) => z.coerce.number().int().min(min).default(def);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: int(4000, 1),
    APP_TIMEZONE: z.string().default('Asia/Kolkata'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    // Proxies in front of the app (Caddy in production = 1). Needed so the real client IP is recorded.
    TRUST_PROXY_HOPS: int(0),
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((s) => s.split(',').map((o) => o.trim()).filter(Boolean)),

    DATABASE_URL: z.string({ error: 'DATABASE_URL is required' }).regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
    DATABASE_POOL_MAX: int(10, 1),
    REDIS_URL: z.string({ error: 'REDIS_URL is required' }).regex(/^rediss?:\/\//, 'must be a redis:// URL'),

    SESSION_COOKIE_NAME: z.string().default('jsk_sid'),
    DEVICE_COOKIE_NAME: z.string().default('jsk_did'),
    MEMBER_SESSION_COOKIE_NAME: z.string().default('jsk_msid'), // member portal sessions (DEC-27), separate from staff // long-lived browser id for new-device sign-in alerts
    SESSION_IDLE_MINUTES: int(30, 1), // fallback only: Settings → Society → Security → "Sign out after inactivity" wins
    SESSION_ABSOLUTE_HOURS: int(12, 1),
    COOKIE_SECURE: bool.default(false),

    LOGIN_MAX_FAILED_PASSWORDS: int(5, 1),
    LOGIN_LOCK_MINUTES: int(15, 1),
    SIGN_IN_LIMIT_PER_15_MIN: int(60, 1), // requests per IP address on the sign-in endpoints

    OTP_PROVIDER: z.enum(['mock', 'email']).default('mock'),
    OTP_MOCK_CODE: z.string().regex(/^\d{6}$/, 'must be exactly 6 digits').default('123456'),
    OTP_TTL_SECONDS: int(300, 30),
    OTP_MAX_ATTEMPTS: int(5, 1),
    OTP_RESEND_AFTER_SECONDS: int(30, 0),
    OTP_MAX_RESENDS: int(3, 0),

    SMTP_HOST: z.string().default('localhost'),
    SMTP_PORT: int(1025, 1),
    SMTP_SECURE: bool.default(false),
    SMTP_USER: z.string().default(''),
    SMTP_PASSWORD: z.string().default(''),
    MAIL_FROM: z.string().default('JSK Society <no-reply@jsk.local>'),
    // smtp = SMTP_* (Mailpit locally, any SMTP relay); brevo = Brevo's web API with BREVO_API_KEY (DEC-17)
    MAIL_DRIVER: z.enum(['smtp', 'brevo']).default('smtp'),
    BREVO_API_KEY: z.string().default(''),

    // Codes by SMS too (AWS End User Messaging SMS); email always goes as well and is the fallback.
    //   none → no SMS · log → written to the log (development) · aws → SendTextMessage (credentials: EC2 role)
    SMS_DRIVER: z.enum(['none', 'log', 'aws']).default('none'),
    SMS_REGION: z.string().default('ap-south-1'),
    // Empty = international route (works without DLT, random sender). After the DLT registration (India local
    // route): the registered sender ID, the Principal Entity ID and the OTP template ID.
    SMS_SENDER_ID: z.string().regex(/^([A-Z]{3,6})?$/, '3–6 capital letters, as registered on DLT').default(''),
    SMS_DLT_ENTITY_ID: z.string().regex(/^\d*$/, 'digits only').default(''),
    SMS_DLT_TEMPLATE_OTP: z.string().regex(/^\d*$/, 'digits only').default(''),
    // Test deployments: only these mobiles (comma-separated, 10 digits) are texted; empty = everyone.
    SMS_ONLY_TO: z.string().default(''),

    SWAGGER_ENABLED: bool.default(true),

    // 32 random bytes, base64. Encrypts Aadhaar/PAN/bank numbers. Back it up with the DB backups.
    FIELD_ENCRYPTION_KEY: z
      .string()
      .default(DEV_FIELD_KEY)
      .refine((k) => Buffer.from(k, 'base64').length === 32, 'must be 32 random bytes, base64-encoded (openssl rand -base64 32)'),
    TEMP_PASSWORD_HOURS: int(72, 1),

    // Links in emails point at the staff app (the frontend), e.g. https://crm.<domain>.
    APP_URL: z.string().url('must be a URL like https://crm.example.org').default('http://localhost:3000'),
    // Background jobs (BullMQ on REDIS_URL): delivering notifications, emails, daily summaries, scans.
    // true = this process runs the worker too (local dev, or a single container). In production the
    // API runs with false and a separate container runs `node dist/worker.js` (always on).
    WORKER_ENABLED: bool.default(false),
    QUEUE_PREFIX: z.string().regex(/^[a-z0-9_-]+$/, 'lowercase letters, digits, - or _').default('jsk'),

    // File storage (uploads, report exports): docs/AWS-SETUP.md. s3 = Amazon S3, or S3Mock locally.
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    STORAGE_LOCAL_DIR: z.string().default('./storage'), // local driver only
    S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'must be a valid S3 bucket name').optional(),
    S3_REGION: z.string().default('ap-south-1'),
    S3_ENDPOINT: z.string().url('must be a URL like http://localhost:9090').optional(), // empty for AWS; S3Mock/other S3-compatible servers only
    S3_FORCE_PATH_STYLE: bool.default(false), // true for S3Mock
    // Empty = the AWS default credential chain (the EC2 instance role in production: no keys on disk).
    // A test deployment without S3: keep uploads and report files on the server's disk (STORAGE_LOCAL_DIR). Back it up.
    STORAGE_ALLOW_LOCAL_IN_PRODUCTION: bool.default(false),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_DRIVER === 's3' && !env.S3_BUCKET) {
      ctx.addIssue({ code: 'custom', path: ['S3_BUCKET'], message: 'is required when STORAGE_DRIVER=s3' });
    }
    if (env.MAIL_DRIVER === 'brevo' && !env.BREVO_API_KEY) {
      ctx.addIssue({ code: 'custom', path: ['BREVO_API_KEY'], message: 'is required when MAIL_DRIVER=brevo' });
    }
    if (!!env.S3_ACCESS_KEY_ID !== !!env.S3_SECRET_ACCESS_KEY) {
      ctx.addIssue({ code: 'custom', path: ['S3_SECRET_ACCESS_KEY'], message: 'set both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or neither (instance role)' });
    }
    if (env.NODE_ENV === 'production') {
      if (env.OTP_PROVIDER === 'mock') {
        ctx.addIssue({ code: 'custom', path: ['OTP_PROVIDER'], message: 'the mock OTP (always the same code) is not allowed in production' });
      }
      if (!env.COOKIE_SECURE) {
        ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: 'must be true in production (HTTPS only)' });
      }
      if (env.STORAGE_DRIVER === 'local' && !env.STORAGE_ALLOW_LOCAL_IN_PRODUCTION) {
        ctx.addIssue({ code: 'custom', path: ['STORAGE_DRIVER'], message: 'local file storage is for development; use s3 in production (docs/AWS-SETUP.md)' });
      }
      if (env.FIELD_ENCRYPTION_KEY === DEV_FIELD_KEY) {
        ctx.addIssue({ code: 'custom', path: ['FIELD_ENCRYPTION_KEY'], message: 'the development key is public; generate a new one for production' });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Injection token for the parsed environment. */
export const ENV = Symbol('ENV');

/** Validates the raw environment; blank values count as "not set" so defaults apply. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== ''));
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  return result.data;
}
