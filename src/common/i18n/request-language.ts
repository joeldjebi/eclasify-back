import { AsyncLocalStorage } from 'node:async_hooks';
import {
  ArgumentMetadata,
  CallHandler,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  ValidationPipe,
} from '@nestjs/common';
import { Request } from 'express';
import { Observable } from 'rxjs';
import { AppLanguage, DEFAULT_LANGUAGE, resolveLanguage } from './language';

/** Requête vue par la résolution de langue (utilisateur posé par JwtAuthGuard). */
type LanguageRequest = Request & {
  user?: { locale?: string | null };
  language?: AppLanguage;
};

/**
 * Langue d'une requête HTTP (`?lang`, puis Accept-Language, puis `users.locale`, puis fr).
 * Mémorisée sur la requête une fois l'utilisateur connu (après la garde d'authentification).
 */
export function requestLanguage(req: Request): AppLanguage {
  const r = req as LanguageRequest;
  if (r.language) return r.language;
  const query = r.query as Record<string, unknown> | undefined;
  return resolveLanguage({
    query: query?.lang,
    acceptLanguage: r.headers?.['accept-language'],
    userLocale: r.user?.locale,
  });
}

const storage = new AsyncLocalStorage<{ language: AppLanguage }>();

/**
 * Langue de la requête en cours, lisible n'importe où dans le traitement (services,
 * présentation du catalogue) sans la passer de fonction en fonction ; fr hors requête.
 */
export function currentLanguage(): AppLanguage {
  return storage.getStore()?.language ?? DEFAULT_LANGUAGE;
}

/** Exécute [fn] avec une langue donnée (tests, tâches de fond). */
export function runWithLanguage<T>(language: AppLanguage, fn: () => T): T {
  return storage.run({ language }, fn);
}

/**
 * Intercepteur global : résout la langue une fois l'utilisateur authentifié et la rend
 * disponible au contrôleur (`@Lang()`) et aux services (`currentLanguage()`).
 */
@Injectable()
export class LanguageInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<LanguageRequest>();
    const language = requestLanguage(req);
    req.language = language;
    // next.handle() est lié au contexte asynchrone courant (AsyncResource) : le
    // contrôleur et ses services s'exécutent donc avec cette langue
    return storage.run({ language }, () => next.handle());
  }
}

/** Langue de la requête (`fr` ou `en`), à injecter dans un contrôleur : `@Lang() lang`. */
export const Lang = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AppLanguage =>
    requestLanguage(ctx.switchToHttp().getRequest<Request>()),
);

/**
 * ValidationPipe global : `lang` est un paramètre commun à toutes les routes, retiré
 * des paramètres de requête avant leur validation (qui refuse les champs inconnus).
 */
export class AppValidationPipe extends ValidationPipe {
  override async transform(value: unknown, metadata: ArgumentMetadata) {
    if (
      metadata.type === 'query' &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      'lang' in value
    ) {
      const rest = { ...(value as Record<string, unknown>) };
      delete rest.lang;
      return super.transform(rest, metadata) as Promise<unknown>;
    }
    return super.transform(value, metadata) as Promise<unknown>;
  }
}
