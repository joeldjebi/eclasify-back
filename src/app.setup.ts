import { INestApplication, RequestMethod } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as compression from 'compression';
import { json, NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { validationExceptionFactory } from './common/errors/friendly-validation';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { requestIdMiddleware } from './common/http/request-id.middleware';
import { AppValidationPipe } from './common/i18n/request-language';
import { Env, NodeEnv } from './config/env.validation';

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
  const config = app.get(ConfigService<Env, true>);
  const isProduction =
    config.get('NODE_ENV', { infer: true }) === NodeEnv.Production;

  // Derrière un répartiteur de charge : la vraie adresse IP du client
  // (indispensable pour limiter les tentatives par adresse)
  const trustProxy = config.get('TRUST_PROXY', { infer: true });
  if (trustProxy > 0) {
    (app as NestExpressApplication).set('trust proxy', trustProxy);
  }

  app.use(requestIdMiddleware);

  // Réponses JSON compressées (gzip) : une liste de 20 enseignements passe de ~70 Ko à ~10 Ko,
  // ce qui compte sur les réseaux mobiles. Les petites réponses (< 1 Ko) et les lectures
  // partielles de fichiers (Range : audio/vidéo en local) ne sont pas compressées.
  app.use(
    compression({
      threshold: 1024,
      filter: (req: Request, res: Response) =>
        !req.headers.range && compression.filter(req, res),
    }),
  );

  // Sous-titres édités par l'église (jusqu'à 5000 lignes) : plus que les 100 Ko par défaut
  const subtitlesBody = json({ limit: '3mb' });
  app.use((req: Request, res: Response, next: NextFunction) =>
    req.method === 'PUT' &&
    /^\/api\/v1\/teachings\/[^/]+\/subtitles\/[^/]+\/?$/.test(req.path)
      ? subtitlesBody(req, res, next)
      : next(),
  );

  // En-têtes de sécurité HTTP
  app.use(
    helmet({
      // La documentation Swagger (hors production) a besoin de scripts en ligne
      contentSecurityPolicy: isProduction ? undefined : false,
      // Les fichiers (audio, images) doivent pouvoir être lus par le back-office et l'app
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // Seules les origines web listées peuvent appeler l'API depuis un navigateur.
  // L'app mobile n'est pas concernée (pas de navigateur).
  const origins = config
    .get('CORS_ORIGINS', { infer: true })
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({
    origin: origins.includes('*') ? true : origins,
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  });

  // Les liens de partage courts (/s/:code) restent à la racine du domaine
  app.setGlobalPrefix('api/v1', {
    exclude: [{ path: 's/:code', method: RequestMethod.GET }],
  });
  app.useGlobalPipes(
    // `?lang` est accepté partout (langue de la réponse), sans être déclaré dans chaque DTO
    new AppValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      // Phrases lisibles (français ou anglais selon la langue) plutôt que les messages techniques de class-validator
      exceptionFactory: validationExceptionFactory,
    }),
  );
  // Réponses d'erreur rassurantes, sans détail technique (Prisma, pile d'appels…)
  app.useGlobalFilters(new AllExceptionsFilter());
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
