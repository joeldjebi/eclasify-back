/**
 * À importer EN PREMIER dans les tests FineoPay : ConfigModule valide l'environnement dès
 * l'import d'AppModule, donc ces valeurs (faux serveur local) doivent être posées avant.
 */
export const FAKE_PORT = 20000 + Math.floor(Math.random() * 20000);
export const CALLBACK_TOKEN = 'test-callback-token-0123456789';
export const API_KEY = 'test-api-key-should-never-leak';

Object.assign(process.env, {
  FINEOPAY_BASE_URL: `http://127.0.0.1:${FAKE_PORT}/api/v1/business/dev`,
  FINEOPAY_CHECKOUT_PATH: '/checkout-link',
  FINEOPAY_BUSINESS_CODE: 'test_business',
  FINEOPAY_API_KEY: API_KEY,
  FINEOPAY_CALLBACK_TOKEN: CALLBACK_TOKEN,
  FINEOPAY_STATUS_PATH: '/transactions/{reference}',
  FINEOPAY_TIMEOUT_MS: '1000',
  FINEOPAY_PENDING_TTL_MINUTES: '120',
});
