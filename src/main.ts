import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp, setupSwagger } from './app.setup';

async function bootstrap() {
  // rawBody : corps brut conservé pour vérifier les signatures des webhooks (FineoPay PSP)
  const app = await NestFactory.create(AppModule, { rawBody: true });
  configureApp(app);
  if (process.env.NODE_ENV !== 'production') {
    setupSwagger(app);
  }
  app.enableShutdownHooks();
  // En production : HOST=127.0.0.1 (l'API n'est joignable qu'à travers Apache)
  await app.listen(process.env.PORT ?? 3000, process.env.HOST ?? '0.0.0.0');
}
void bootstrap();
