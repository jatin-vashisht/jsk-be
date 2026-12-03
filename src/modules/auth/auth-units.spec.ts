import type { Mailer, MailMessage } from '../../infra/mail/mailer';
import { EmailOtpSender, MockOtpSender } from './otp-sender';
import { describeDevice, newDeviceAlertText, newDeviceId, validDeviceId } from './device';
import { maskDestination } from './otp.service';
import { hashPassword, verifyPassword } from './password';

describe('maskDestination', () => {
  it('masks emails and Indian mobile numbers', () => {
    expect(maskDestination('krishna.v@jsk.local')).toBe('k•••@jsk.local');
    expect(maskDestination('9811045672')).toBe('+91 98XXX XX672');
    expect(maskDestination('+91 98110 45672')).toBe('+91 98XXX XX672');
  });
});

describe('OTP senders', () => {
  const sent: MailMessage[] = [];
  const mailer = { send: async (m: MailMessage) => void sent.push(m) } as unknown as Mailer;

  it('email: login code in subject and body, with a warning not to share it', async () => {
    await new EmailOtpSender(mailer).send({ to: 'a@b.c', code: '482913', purpose: 'login', recipientName: 'Meena', expiresInMinutes: 5 });
    expect(sent[0]).toMatchObject({ to: 'a@b.c', subject: 'Your sign-in code: 482913' });
    expect(sent[0].text).toContain('Hello Meena');
    expect(sent[0].text).toContain('482913');
    expect(sent[0].text).toContain('5 minutes');
    expect(sent[0].text).toMatch(/Never share/);
  });

  it('email: an approval code names what is being approved', async () => {
    await new EmailOtpSender(mailer).send({ to: 'a@b.c', code: '111222', purpose: 'approval', recipientName: 'Krishna', expiresInMinutes: 5, actionText: 'Approve loan LN-2026-0134 for ₹50,000' });
    expect(sent[1].subject).toBe('Approval code: 111222');
    expect(sent[1].text).toContain('to approve: Approve loan LN-2026-0134 for ₹50,000');
  });

  it('mock: sends nothing and reports itself as the mock provider', async () => {
    const mock = new MockOtpSender();
    await mock.send({ to: 'a@b.c', code: '123456', purpose: 'login', recipientName: 'x', expiresInMinutes: 5 });
    expect(mock.provider).toBe('mock');
    expect(sent).toHaveLength(2);
  });
});

describe('passwords', () => {
  it('hashes with argon2id and verifies', async () => {
    const h = await hashPassword('Jsk@12345');
    expect(h).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(h, 'Jsk@12345')).toBe(true);
    expect(await verifyPassword(h, 'jsk@12345')).toBe(false);
  });

  it('treats a corrupt stored hash as a wrong password instead of crashing', async () => {
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
  });
});

describe('describeDevice / device cookie', () => {
  it('names the browser and OS from the user agent', () => {
    expect(describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')).toEqual({ browser: 'Chrome', os: 'Windows', label: 'Windows · Chrome' });
    expect(describeDevice('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36').label).toBe('Android · Chrome');
    expect(describeDevice(null)).toEqual({ browser: null, os: null, label: 'Unknown device' });
    expect(describeDevice('curl/8.4.0').label).toBe('Unknown device');
  });
  it('issues random device ids and only accepts well-formed ones', () => {
    const a = newDeviceId();
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newDeviceId()).not.toBe(a);
    expect(validDeviceId(a)).toBe(a);
    expect(validDeviceId('bad value!')).toBeNull();
    expect(validDeviceId(undefined)).toBeNull();
    expect(validDeviceId('x'.repeat(65))).toBeNull();
  });
});

describe('newDeviceAlertText', () => {
  const base = { fullName: 'Meena Kumari', staffNo: 'STF-004', device: 'Android · Chrome', when: '12 Nov 2026, 12:00 PM' };
  it('names the device, time and IP, and says what to do', () => {
    const text = newDeviceAlertText({ ...base, ip: '49.36.1.2' });
    expect(text).toContain('Your JSK account (STF-004) just signed in from a new device:');
    expect(text).toContain('Device: Android · Chrome');
    expect(text).toContain('When: 12 Nov 2026, 12:00 PM (India time)');
    expect(text).toContain('IP address: 49.36.1.2');
    expect(text).toContain("If this wasn't you, ask the super admin to reset your password right away.");
  });
  it('leaves the IP line out when the IP is unknown', () => {
    expect(newDeviceAlertText({ ...base, ip: null })).not.toContain('IP address');
  });
});
