import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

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
