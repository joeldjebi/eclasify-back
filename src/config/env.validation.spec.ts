import 'reflect-metadata';
import { validateEnv } from './env.validation';

const base = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_ACCESS_SECRET: 'x'.repeat(40),
  OTP_SECRET: 'y'.repeat(40),
  STORAGE_SIGNING_SECRET: 'z'.repeat(40),
  CORS_ORIGINS: 'https://bo.eclesify.com',
  PRAYER_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
};
const withSms = {
  ...base,
  SMS_DRIVER: 'http',
  SMS_HTTP_URL: 'https://sms.example.com/send',
};

describe('validateEnv', () => {
  it('accepte une configuration de production correcte', () => {
    const env = validateEnv(withSms);
    expect(env.CORS_ORIGINS).toBe('https://bo.eclesify.com');
    expect(env.TRUST_PROXY).toBe(0);
  });

  it('considère une variable vide comme absente', () => {
    const env = validateEnv({ ...withSms, OTP_DEFAULT_CODE: '' });
    expect(env.OTP_DEFAULT_CODE).toBeUndefined();
  });

  it('refuse le code OTP universel en production', () => {
    expect(() => validateEnv({ ...withSms, OTP_DEFAULT_CODE: '2604' })).toThrow(
      /OTP_DEFAULT_CODE est interdit en production/,
    );
  });

  it('refuse un CORS ouvert à tous en production', () => {
    expect(() => validateEnv({ ...withSms, CORS_ORIGINS: '*' })).toThrow(
      /CORS_ORIGINS="\*" est interdit en production/,
    );
  });

  it('refuse un secret trop court', () => {
    expect(() => validateEnv({ ...base, JWT_ACCESS_SECRET: 'court' })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
  });
});

describe('validateEnv — demandes de prière', () => {
  it('exige une clé de chiffrement de 32 octets', () => {
    const { PRAYER_ENCRYPTION_KEY: _k, ...sansCle } = {
      ...base,
      SMS_DRIVER: 'http',
      SMS_HTTP_URL: 'https://sms.example.com/send',
    };
    void _k;
    expect(() => validateEnv(sansCle)).toThrow(/PRAYER_ENCRYPTION_KEY/);
    expect(() =>
      validateEnv({ ...withSms, PRAYER_ENCRYPTION_KEY: 'trop-courte' }),
    ).toThrow(/PRAYER_ENCRYPTION_KEY/);
  });
});

describe('validateEnv — SMS', () => {
  const prod = {
    ...base,
    SMS_DRIVER: 'orange',
    ORANGE_SMS_CLIENT_ID: 'id',
    ORANGE_SMS_CLIENT_SECRET: 'secret',
    ORANGE_SMS_SENDER: 'tel:+2250000',
  };

  it('refuse le pilote log en production', () => {
    expect(() => validateEnv(base)).toThrow(/SMS_DRIVER=log est interdit/);
  });

  it('accepte Orange avec ses variables', () => {
    const env = validateEnv({ ...prod, ORANGE_SMS_SENDER_NAME: 'Eclesify' });
    expect(env.SMS_DRIVER).toBe('orange');
    expect(env.OTP_LENGTH).toBe(4);
  });

  it('exige les variables du pilote choisi', () => {
    expect(() =>
      validateEnv({ ...prod, ORANGE_SMS_CLIENT_SECRET: '' }),
    ).toThrow(/ORANGE_SMS_CLIENT_SECRET/);
    expect(() =>
      validateEnv({ ...prod, ORANGE_SMS_SENDER: '+2250000' }),
    ).toThrow(/ORANGE_SMS_SENDER/);
    expect(() =>
      validateEnv({
        ...base,
        SMS_DRIVER: 'twilio',
        TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
        TWILIO_AUTH_TOKEN: 't',
      }),
    ).toThrow(/TWILIO_FROM ou TWILIO_MESSAGING_SERVICE_SID/);
    expect(() =>
      validateEnv({
        ...base,
        SMS_DRIVER: 'http',
        SMS_HTTP_URL: 'http://x.test',
      }),
    ).toThrow(/https/);
  });

  it('accepte Twilio et la passerelle http', () => {
    expect(
      validateEnv({
        ...base,
        SMS_DRIVER: 'twilio',
        TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
        TWILIO_AUTH_TOKEN: 't',
        TWILIO_FROM: 'Eclesify',
      }).SMS_DRIVER,
    ).toBe('twilio');
    expect(
      validateEnv({
        ...base,
        SMS_DRIVER: 'http',
        SMS_HTTP_URL: 'https://x.test/sms',
      }).SMS_DRIVER,
    ).toBe('http');
  });

  it('code universel de la même longueur que OTP_LENGTH (hors production)', () => {
    const staging = { ...base, NODE_ENV: 'staging' };
    expect(
      validateEnv({ ...staging, OTP_DEFAULT_CODE: '2604' }).OTP_DEFAULT_CODE,
    ).toBe('2604');
    expect(() =>
      validateEnv({ ...staging, OTP_LENGTH: '6', OTP_DEFAULT_CODE: '2604' }),
    ).toThrow(/6 chiffres/);
  });

  it('MAIL_SECURE=false reste faux', () => {
    expect(validateEnv({ ...prod, MAIL_SECURE: 'false' }).MAIL_SECURE).toBe(
      false,
    );
  });
});
