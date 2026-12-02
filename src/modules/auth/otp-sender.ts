import { Inject, Injectable, Logger } from '@nestjs/common';
import { Mailer } from '../../infra/mail/mailer';
import type { OtpPurpose } from './auth.schema';

export type OtpMessage = { to: string; code: string; purpose: OtpPurpose; recipientName: string; expiresInMinutes: number; actionText?: string };

/** How a code reaches the person. Chosen by OTP_PROVIDER; adding SMS later = one more class. */
export abstract class OtpSender {
  abstract readonly provider: string;
  abstract readonly channel: 'email' | 'sms';
  abstract send(message: OtpMessage): Promise<void>;
}

/** Development/test only: sends nothing. The code is always OTP_MOCK_CODE (123456). */
@Injectable()
export class MockOtpSender extends OtpSender {
  readonly provider = 'mock';
  readonly channel = 'email' as const;
  private readonly logger = new Logger('MockOtpSender');

  async send(message: OtpMessage): Promise<void> {
    this.logger.debug(`Mock OTP for ${message.to} (${message.purpose}); use the fixed mock code`);
  }
}

/** Emails the code (Mailpit locally, Brevo in production). */
@Injectable()
export class EmailOtpSender extends OtpSender {
  readonly provider = 'email';
  readonly channel = 'email' as const;

  constructor(@Inject(Mailer) private readonly mailer: Mailer) {
    super();
  }

  async send(m: OtpMessage): Promise<void> {
    const what = m.purpose === 'approval' && m.actionText ? `to approve: ${m.actionText}` : 'to sign in to the JSK Society CRM';
    await this.mailer.send({
      to: m.to,
      subject: m.purpose === 'approval' ? `Approval code: ${m.code}` : `Your sign-in code: ${m.code}`,
      text: [`Hello ${m.recipientName},`, '', `Your one-time code ${what} is ${m.code}.`, `It expires in ${m.expiresInMinutes} minutes. Never share it with anyone, including society staff.`, '', 'If you did not try to sign in, tell the super admin immediately.'].join('\n'),
    });
  }
}
