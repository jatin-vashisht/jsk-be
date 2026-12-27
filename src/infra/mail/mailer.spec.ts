import { parseEnv } from '../../config/env';
import { Mailer, parseAddress } from './mailer';

const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/db', REDIS_URL: 'redis://localhost:6379/0' };

describe('Mailer', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads "Name <email>" senders', () => {
    expect(parseAddress('JSK Society <noreply@example.org>')).toEqual({ name: 'JSK Society', email: 'noreply@example.org' });
    expect(parseAddress('noreply@example.org')).toEqual({ email: 'noreply@example.org' });
  });

  it('MAIL_DRIVER=brevo posts to Brevo’s transactional API with the API key', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{"messageId":"x"}', { status: 201 }));
    vi.stubGlobal('fetch', fetch);
    const mailer = new Mailer(parseEnv({ ...base, MAIL_DRIVER: 'brevo', BREVO_API_KEY: 'xkeysib-test', MAIL_FROM: 'JSK Society <noreply@example.org>' }));
    await mailer.send({ to: 'owner+krishna.v@example.com', subject: 'Your sign-in code: 482913', text: 'Hello' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect((init.headers as Record<string, string>)['api-key']).toBe('xkeysib-test');
    expect(JSON.parse(init.body as string)).toEqual({ sender: { name: 'JSK Society', email: 'noreply@example.org' }, to: [{ email: 'owner+krishna.v@example.com' }], subject: 'Your sign-in code: 482913', textContent: 'Hello' });
  });

  it('a refusal from Brevo is an error (the outbox retries it)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"message":"Key not found"}', { status: 401 })));
    const mailer = new Mailer(parseEnv({ ...base, MAIL_DRIVER: 'brevo', BREVO_API_KEY: 'bad' }));
    await expect(mailer.send({ to: 'a@b.in', subject: 's', text: 't' })).rejects.toThrow(/Brevo refused the email \(401\)/);
  });

  it('settings: Brevo needs its key; local file storage in production only when explicitly allowed', () => {
    expect(() => parseEnv({ ...base, MAIL_DRIVER: 'brevo' })).toThrow(/BREVO_API_KEY: is required when MAIL_DRIVER=brevo/);
    const prod = { ...base, NODE_ENV: 'production', OTP_PROVIDER: 'email', COOKIE_SECURE: 'true', FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') };
    expect(() => parseEnv({ ...prod, STORAGE_DRIVER: 'local' })).toThrow(/STORAGE_DRIVER/);
    expect(parseEnv({ ...prod, STORAGE_DRIVER: 'local', STORAGE_ALLOW_LOCAL_IN_PRODUCTION: 'true' })).toMatchObject({ STORAGE_DRIVER: 'local' });
  });
});
