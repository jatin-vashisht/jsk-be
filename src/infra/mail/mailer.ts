import { Global, Inject, Injectable, Module } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { ENV, type Env } from '../../config/env';

export type MailMessage = { to: string; subject: string; text: string; html?: string };

/** "JSK Society <no-reply@x.in>" → { name, email }. */
export function parseAddress(from: string): { name?: string; email: string } {
  const m = from.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return m ? { ...(m[1] ? { name: m[1].replace(/^"|"$/g, '') } : {}), email: m[2] } : { email: from.trim() };
}

/**
 * Sends email. MAIL_DRIVER=smtp: over SMTP (Mailpit locally at http://localhost:8025, or any relay).
 * MAIL_DRIVER=brevo: Brevo's transactional web API with BREVO_API_KEY (the owner's existing account, DEC-17).
 */
@Injectable()
export class Mailer {
  private readonly transport: Transporter;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.transport = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
    });
  }

  async send(msg: MailMessage): Promise<void> {
    if (this.env.MAIL_DRIVER === 'brevo') return this.sendWithBrevo(msg);
    await this.transport.sendMail({ from: this.env.MAIL_FROM, ...msg });
  }

  private async sendWithBrevo(msg: MailMessage): Promise<void> {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': this.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: parseAddress(this.env.MAIL_FROM), to: [{ email: msg.to }], subject: msg.subject, textContent: msg.text, ...(msg.html ? { htmlContent: msg.html } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Brevo refused the email (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
}

@Global()
@Module({ providers: [Mailer], exports: [Mailer] })
export class MailModule {}
