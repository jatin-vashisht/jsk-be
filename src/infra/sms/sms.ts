import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { PinpointSMSVoiceV2Client, SendTextMessageCommand, type SendTextMessageCommandInput } from '@aws-sdk/client-pinpoint-sms-voice-v2';
import { ENV, type Env } from '../../config/env';

/** One text message. `template` names the DLT template it must match (India local route). */
export type SmsMessage = { to: string; text: string; template: 'otp' };

/** How a text reaches a phone. Chosen by SMS_DRIVER; `enabled` is false when SMS is off. */
export abstract class SmsSender {
  abstract readonly enabled: boolean;
  abstract send(message: SmsMessage): Promise<void>;
}

/** "9811045672" / "+91 98110 45672" → "+919811045672"; anything that isn't a 10-digit Indian mobile → null. */
export function toE164(mobile: string): string | null {
  const d = mobile.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}

/**
 * SMS_ONLY_TO (test deployments): only listed mobiles may be texted. Empty allows everyone; a value with no valid
 * number ("none") allows nobody, so a typo can never open SMS to every number in the database.
 */
export function smsAllowed(mobile: string, onlyTo: string): boolean {
  if (!onlyTo.trim()) return true;
  const list = onlyTo.split(',').map((x) => toE164(x.trim())).filter(Boolean);
  return list.includes(toE164(mobile));
}

/**
 * The code message. The wording never changes: in India the text must match the template registered on DLT
 * (register it with {#var#} in place of the code and the minutes).
 */
export function otpSmsText(code: string, purpose: 'login' | 'approval', minutes: number): string {
  return `${code} is your Jai Shri Vishnu Society ${purpose === 'approval' ? 'approval' : 'sign-in'} code. It expires in ${minutes} minutes. Do not share it with anyone.`;
}

@Injectable()
export class NoSmsSender extends SmsSender {
  readonly enabled = false;
  async send(): Promise<void> {}
}

/** Development: the text goes to the log instead of a phone. */
@Injectable()
export class LogSmsSender extends SmsSender {
  readonly enabled = true;
  private readonly logger = new Logger('Sms');
  async send(m: SmsMessage): Promise<void> {
    this.logger.log(`SMS to ${m.to.slice(0, 2)}XXXXX${m.to.slice(-3)}: ${m.text.replace(/^\d{6}/, '••••••')}`);
  }
}

type SendClient = { send(command: SendTextMessageCommand): Promise<unknown> };

/**
 * AWS End User Messaging SMS (`SendTextMessage`). Without a sender ID it uses the international route to India
 * (no DLT needed, random sender); with SMS_SENDER_ID + DLT entity and template IDs it uses the local route.
 * Credentials come from the default chain: the EC2 instance role in production.
 */
export class AwsSmsSender extends SmsSender {
  readonly enabled = true;
  private readonly client: SendClient;

  constructor(
    private readonly env: Env,
    client?: SendClient,
  ) {
    super();
    this.client = client ?? new PinpointSMSVoiceV2Client({ region: env.SMS_REGION });
  }

  async send(m: SmsMessage): Promise<void> {
    const to = toE164(m.to);
    if (!to) throw new Error(`${m.to} is not a 10-digit Indian mobile`);
    const input: SendTextMessageCommandInput = { DestinationPhoneNumber: to, MessageBody: m.text, MessageType: 'TRANSACTIONAL' };
    if (this.env.SMS_SENDER_ID) input.OriginationIdentity = this.env.SMS_SENDER_ID;
    const templateId = m.template === 'otp' ? this.env.SMS_DLT_TEMPLATE_OTP : '';
    if (this.env.SMS_DLT_ENTITY_ID && templateId) input.DestinationCountryParameters = { IN_ENTITY_ID: this.env.SMS_DLT_ENTITY_ID, IN_TEMPLATE_ID: templateId };
    await this.client.send(new SendTextMessageCommand(input));
  }
}

@Global()
@Module({
  providers: [
    NoSmsSender,
    LogSmsSender,
    {
      provide: SmsSender,
      inject: [ENV, NoSmsSender, LogSmsSender],
      useFactory: (env: Env, none: NoSmsSender, log: LogSmsSender) => (env.SMS_DRIVER === 'aws' ? new AwsSmsSender(env) : env.SMS_DRIVER === 'log' ? log : none),
    },
  ],
  exports: [SmsSender],
})
export class SmsModule {}
