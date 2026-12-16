/**
 * Envoie un SMS de test avec le pilote configuré (SMS_DRIVER du .env).
 * Usage : npx tsx scripts/sms-test.ts +2250700000000
 * N'affiche que le statut, jamais d'identifiant ni de mot de passe.
 */
import 'dotenv/config';
import { validateEnv } from '../src/config/env.validation';
import { createSmsSender } from '../src/sms/sms.module';
import { maskPhone } from '../src/sms/sms.types';

async function main() {
  const to = process.argv[2];
  if (!to) {
    console.error('Usage : npx tsx scripts/sms-test.ts +2250700000000');
    process.exit(2);
  }
  const env = validateEnv(process.env);
  const config = { get: (k: keyof typeof env) => env[k] };
  const sender = createSmsSender(config as never);
  console.log(`Pilote : ${sender.name} ; destinataire : ${maskPhone(to)}`);
  try {
    await sender.send(
      to,
      'Eclesify : SMS de test. Si vous le lisez, la configuration fonctionne.',
    );
    console.log('Statut : ENVOYÉ (accepté par le fournisseur)');
  } catch (error) {
    console.error(
      `Statut : ÉCHEC — ${error instanceof Error ? error.message : 'erreur inconnue'}`,
    );
    process.exitCode = 1;
  }
}

void main();
