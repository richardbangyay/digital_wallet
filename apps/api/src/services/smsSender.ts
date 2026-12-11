import type { Logger } from 'pino';
import type { Config } from '../config';

export interface SmsSender {
  send(toE164: string, body: string): Promise<void>;
}

/** Development only: writes the message to the log instead of sending it. */
export class ConsoleSmsSender implements SmsSender {
  public readonly outbox: { to: string; body: string }[] = [];
  constructor(private readonly logger?: Logger) {}
  async send(to: string, body: string) {
    this.outbox.push({ to, body });
    this.logger?.warn({ to, sms: body }, '[dev] SMS not sent (SMS_SENDER=console)');
  }
}

export class TwilioSmsSender implements SmsSender {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly client: any, private readonly from: string) {}
  async send(to: string, body: string) {
    await this.client.messages.create({ to, from: this.from, body });
  }
}

export function createTwilioClient(cfg: Config) {
  if (!cfg.TWILIO_ACCOUNT_SID || !cfg.TWILIO_AUTH_TOKEN) throw new Error('Twilio credentials are not configured');
  // Lazy require keeps the Twilio SDK out of the test/dev path when it is not used.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const twilio = require('twilio');
  return twilio(cfg.TWILIO_ACCOUNT_SID, cfg.TWILIO_AUTH_TOKEN);
}

export function createSmsSender(cfg: Config, logger: Logger): SmsSender {
  if (cfg.SMS_SENDER === 'twilio') {
    if (!cfg.TWILIO_FROM_NUMBER) throw new Error('SMS_SENDER=twilio requires TWILIO_FROM_NUMBER');
    return new TwilioSmsSender(createTwilioClient(cfg), cfg.TWILIO_FROM_NUMBER);
  }
  return new ConsoleSmsSender(logger);
}
