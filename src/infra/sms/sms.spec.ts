import { parseEnv } from '../../config/env';
import { AwsSmsSender, otpSmsText, smsAllowed, toE164 } from './sms';

const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/db', REDIS_URL: 'redis://localhost:6379/0' };

describe('SMS helpers', () => {
  it('formats Indian mobiles as E.164 and refuses anything else', () => {
    expect(toE164('9811045672')).toBe('+919811045672');
    expect(toE164('+91 98110 45672')).toBe('+919811045672');
    expect(toE164('12345')).toBeNull();
    expect(toE164('')).toBeNull();
  });

  it('SMS_ONLY_TO limits who may be texted (test deployments); empty means everyone', () => {
    expect(smsAllowed('9811045672', '')).toBe(true);
    expect(smsAllowed('9811045672', '9811045672, 9876500000')).toBe(true);
    expect(smsAllowed('+91 98765 00000', '9811045672,9876500000')).toBe(true);
    expect(smsAllowed('9811000000', '9811045672,9876500000')).toBe(false);
    // A value with no valid number (e.g. "none") texts nobody: it must never fall back to everyone.
    expect(smsAllowed('9811045672', 'none')).toBe(false);
    expect(smsAllowed('9811045672', ' ')).toBe(true);
  });

  it('uses one fixed wording per purpose (the text registered as the DLT template)', () => {
    expect(otpSmsText('482913', 'login', 5)).toBe('482913 is your Jai Shri Vishnu Society sign-in code. It expires in 5 minutes. Do not share it with anyone.');
    expect(otpSmsText('482913', 'approval', 5)).toBe('482913 is your Jai Shri Vishnu Society approval code. It expires in 5 minutes. Do not share it with anyone.');
  });
});

describe('AwsSmsSender (AWS End User Messaging SMS)', () => {
  const sent: unknown[] = [];
  const client = { send: async (cmd: { input: unknown }) => (sent.push(cmd.input), { MessageId: 'm-1' }) };
  beforeEach(() => (sent.length = 0));

  it('international route by default: transactional, no sender ID or DLT fields', async () => {
    const sms = new AwsSmsSender(parseEnv({ ...base, SMS_DRIVER: 'aws' }), client);
    await sms.send({ to: '9811045672', text: 'hi', template: 'otp' });
    expect(sent[0]).toEqual({ DestinationPhoneNumber: '+919811045672', MessageBody: 'hi', MessageType: 'TRANSACTIONAL' });
  });

  it('local route once DLT is done: sender ID plus entity and template IDs', async () => {
    const env = parseEnv({ ...base, SMS_DRIVER: 'aws', SMS_SENDER_ID: 'JSVSOC', SMS_DLT_ENTITY_ID: '1101234567890', SMS_DLT_TEMPLATE_OTP: '1107160000000000001' });
    await new AwsSmsSender(env, client).send({ to: '9811045672', text: 'hi', template: 'otp' });
    expect(sent[0]).toEqual({
      DestinationPhoneNumber: '+919811045672',
      MessageBody: 'hi',
      MessageType: 'TRANSACTIONAL',
      OriginationIdentity: 'JSVSOC',
      DestinationCountryParameters: { IN_ENTITY_ID: '1101234567890', IN_TEMPLATE_ID: '1107160000000000001' },
    });
  });

  it('refuses numbers that are not Indian mobiles before calling AWS', async () => {
    const sms = new AwsSmsSender(parseEnv({ ...base, SMS_DRIVER: 'aws' }), client);
    await expect(sms.send({ to: '123', text: 'hi', template: 'otp' })).rejects.toThrow(/not a 10-digit Indian mobile/);
    expect(sent).toHaveLength(0);
  });
});
