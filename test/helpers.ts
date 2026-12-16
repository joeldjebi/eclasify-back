import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { MAIL_SENDER, MailMessage, MailSender } from '../src/mail/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';

export async function createTestApp(): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  configureApp(app);
  await app.init();
  return app;
}

/** Numéro ivoirien aléatoire à 10 chiffres. */
export function randomCiPhone(): string {
  return `07${Math.floor(Math.random() * 1e8)
    .toString()
    .padStart(8, '0')}`;
}

/** Connexion mobile avec le code OTP universel ; renvoie le jeton d'accès. */
export async function loginWithOtp(
  app: INestApplication<App>,
  phone: string,
): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/otp/verify')
    .send({ country: 'CI', phone, code: '2604' })
    .expect(200);
  return (res.body as { accessToken: string }).accessToken;
}

/** Connexion du Super Admin ; renvoie le jeton d'accès. */
export async function loginSuperAdmin(
  app: INestApplication<App>,
): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({
      email: process.env.SUPER_ADMIN_EMAIL,
      password: process.env.SUPER_ADMIN_PASSWORD,
    })
    .expect(200);
  return (res.body as { accessToken: string }).accessToken;
}

/** Marque l'adresse e-mail d'un compte comme vérifiée (les comptes créés par /auth/register ne le sont pas). */
export async function markEmailVerified(
  app: INestApplication<App>,
  email: string,
): Promise<void> {
  await app.get(PrismaService).user.updateMany({
    where: { email: email.toLowerCase() },
    data: { emailVerifiedAt: new Date() },
  });
}

/** Inscription back-office dont l'adresse est aussitôt vérifiée ; renvoie les jetons. */
export async function registerVerified(
  app: INestApplication<App>,
  body: {
    email: string;
    password: string;
    firstName: string;
    lastName: string;
  },
): Promise<{ accessToken: string; refreshToken: string }> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/register')
    .send(body)
    .expect(201);
  await markEmailVerified(app, body.email);
  return res.body as { accessToken: string; refreshToken: string };
}

/** Application de test dont les e-mails sont capturés (aucun envoi réel). */
export async function createTestAppWithMail(
  failFor: Set<string> = new Set(),
): Promise<{
  app: INestApplication<App>;
  sent: MailMessage[];
  times: number[];
}> {
  const sent: MailMessage[] = [];
  const times: number[] = [];
  const fake: MailSender = {
    name: 'fake',
    send: (message) => {
      if (failFor.has(message.to)) {
        return Promise.reject(new Error('Boîte pleine (test)'));
      }
      sent.push(message);
      times.push(Date.now());
      return Promise.resolve();
    },
  };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MAIL_SENDER)
    .useValue(fake)
    .compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  configureApp(app);
  await app.init();
  return { app, sent, times };
}

/** Marque comme vérifiée l'adresse du compte propriétaire d'un jeton d'accès. */
export async function markVerifiedByToken(
  app: INestApplication<App>,
  accessToken: string,
): Promise<void> {
  const payload = JSON.parse(
    Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8'),
  ) as { sub: string };
  await app.get(PrismaService).user.update({
    where: { id: payload.sub },
    data: { emailVerifiedAt: new Date() },
  });
}
