import { INestApplication, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { PrismaExceptionFilter } from './common/filters/prisma-exception.filter';

// Les BigInt (tailles de fichiers) ne sont pas sérialisables en JSON par défaut
declare global {
  interface BigInt {
    toJSON(): number;
  }
}
BigInt.prototype.toJSON = function (this: bigint) {
  return Number(this);
};

// Configuration commune à l'application et aux tests e2e
export function configureApp(app: INestApplication) {
  app.setGlobalPrefix('api/v1');
  app.enableCors();
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new PrismaExceptionFilter());
}

// Documentation interactive de l'API : /api/docs
export function setupSwagger(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('Eclesify API')
    .setDescription(
      "API d'Eclesify : app mobile des fidèles, back-office des églises, console Super Admin.",
    )
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('api/docs', app, () =>
    SwaggerModule.createDocument(app, config),
  );
}
