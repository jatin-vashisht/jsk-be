import type { Mailer, MailMessage } from '../../infra/mail/mailer';
import { EmailOtpSender, MockOtpSender } from './otp-sender';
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
