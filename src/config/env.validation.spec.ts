import 'reflect-metadata';
import { validateEnv } from './env.validation';

const base = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  JWT_ACCESS_SECRET: 'x'.repeat(40),
  OTP_SECRET: 'y'.repeat(40),
  STORAGE_SIGNING_SECRET: 'z'.repeat(40),
  CORS_ORIGINS: 'https://bo.eclesify.com',
};

describe('validateEnv', () => {
  it('accepte une configuration de production correcte', () => {
    const env = validateEnv(base);
    expect(env.CORS_ORIGINS).toBe('https://bo.eclesify.com');
    expect(env.TRUST_PROXY).toBe(0);
  });

  it('considère une variable vide comme absente', () => {
    const env = validateEnv({ ...base, OTP_DEFAULT_CODE: '' });
    expect(env.OTP_DEFAULT_CODE).toBeUndefined();
  });

  it('refuse le code OTP universel en production', () => {
    expect(() => validateEnv({ ...base, OTP_DEFAULT_CODE: '2604' })).toThrow(
      /OTP_DEFAULT_CODE est interdit en production/,
    );
  });

  it('refuse un CORS ouvert à tous en production', () => {
    expect(() => validateEnv({ ...base, CORS_ORIGINS: '*' })).toThrow(
      /CORS_ORIGINS="\*" est interdit en production/,
    );
  });

  it('refuse un secret trop court', () => {
    expect(() => validateEnv({ ...base, JWT_ACCESS_SECRET: 'court' })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
  });
});
