import {
  FetchFn,
  isRetryableStatus,
  networkError,
  readErrorBody,
  SmsSendError,
  SmsSender,
} from '../sms.types';

export interface TwilioSmsOptions {
  accountSid: string;
  authToken: string;
  /** Numéro (E.164) ou identifiant alphanumérique d'expéditeur */
  from?: string;
  /** Service de messagerie (prioritaire sur [from]) */
  messagingServiceSid?: string;
  timeoutMs: number;
  fetch?: FetchFn;
}

/**
 * Twilio Programmable Messaging.
 * Documentation : https://www.twilio.com/docs/messaging/api/message-resource#create-a-message-resource
 *
 *    POST https://api.twilio.com/2010-04-01/Accounts/{AccountSid}/Messages.json
 *    Authentification HTTP Basic (AccountSid:AuthToken),
 *    Content-Type: application/x-www-form-urlencoded
 *    To=+225…&Body=…&From=… (ou MessagingServiceSid=MG…)
 *    → 201 Created { sid, status: "queued", … } ; erreur : { code, message, more_info, status }.
 */
export class TwilioSmsSender implements SmsSender {
  readonly name = 'twilio';
  private readonly fetch: FetchFn;

  constructor(private readonly options: TwilioSmsOptions) {
    this.fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    if (!options.from && !options.messagingServiceSid) {
      throw new Error(
        'Twilio : TWILIO_FROM ou TWILIO_MESSAGING_SERVICE_SID requis.',
      );
    }
  }

  async send(to: string, message: string): Promise<void> {
    const { accountSid, authToken, from, messagingServiceSid } = this.options;
    const form = new URLSearchParams({ To: to, Body: message });
    if (messagingServiceSid)
      form.set('MessagingServiceSid', messagingServiceSid);
    else if (from) form.set('From', from);

    let res: Response;
    try {
      res = await this.fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: form.toString(),
          signal: AbortSignal.timeout(this.options.timeoutMs),
        },
      );
    } catch (error) {
      throw networkError('twilio', error);
    }
    if (res.ok) return;
    throw new SmsSendError(
      `twilio : envoi refusé (${res.status}) ${await readErrorBody(res)}`,
      isRetryableStatus(res.status),
      res.status,
    );
  }
}
