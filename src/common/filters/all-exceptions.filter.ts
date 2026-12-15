import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { Prisma } from '../../generated/prisma/client';
import {
  defaultErrorCode,
  ErrorCode,
  friendlyMessage,
  prismaErrorToHttp,
} from '../errors/friendly-messages';
import {
  FriendlyValidationException,
  friendlyValidation,
} from '../errors/friendly-validation';
import { requestLanguage } from '../i18n/request-language';

/** Messages d'origine qui signifient « session à renouveler ». */
const SESSION_MESSAGES = new Set([
  'Jeton invalide ou expiré.',
  'Session expirée, reconnectez-vous.',
  'Compte indisponible.',
]);

/** Champs du corps d'erreur gérés par le filtre (les autres sont conservés). */
const RESERVED = new Set(['statusCode', 'message', 'error', 'errorCode']);

interface Normalized {
  status: number;
  raw?: string;
  extras: Record<string, unknown>;
}

/**
 * Filtre global : toutes les réponses d'erreur ont la même forme et ne montrent jamais
 * de détail technique.
 *
 * `{ statusCode, error, message, errorCode, requestId, ...champs métier (code, retryAfterSec…) }`
 *
 * - `message` : phrase rassurante, prête à être affichée, dans la langue de la requête
 *   (`?lang`, Accept-Language, langue du compte ; français par défaut) ;
 * - `errorCode` : code stable pour les applications (`code` métier s'il existe) ;
 * - `requestId` : identifiant à communiquer au support, retrouvé dans les journaux.
 * Le détail (pile d'appels, erreur Prisma) part uniquement dans les journaux.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Erreurs');

  catch(exception: unknown, host: ArgumentsHost) {
    // Temps réel (Socket.IO) : pas de réponse HTTP à écrire
    if (host.getType() !== 'http') {
      this.logger.warn(`Temps réel : ${String(exception)}`);
      return;
    }
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { id?: string }>();
    if (response.headersSent) return;

    const requestId =
      request.id ?? (response.getHeader('X-Request-Id') as string | undefined);
    const { status, raw, extras } = this.normalize(exception);
    const lang = requestLanguage(request);

    if (status >= 500) {
      const detail =
        exception instanceof Error
          ? (exception.stack ?? exception.message)
          : String(exception);
      this.logger.error(
        `${request.method} ${request.originalUrl} ${status} rid=${requestId}`,
        detail,
      );
    } else if (raw && friendlyMessage(status, raw) !== raw) {
      this.logger.debug(
        `${request.method} ${request.originalUrl} ${status} rid=${requestId} : ${raw}`,
      );
    }

    const businessCode =
      typeof extras.code === 'string' ? extras.code : undefined;
    const errorCode =
      (typeof extras.errorCode === 'string' ? extras.errorCode : undefined) ??
      businessCode ??
      (status === 401 && raw && SESSION_MESSAGES.has(raw)
        ? ErrorCode.SessionExpired
        : defaultErrorCode(status));

    const safeExtras = status >= 500 ? {} : extras;
    delete safeExtras.errorCode;

    let message = friendlyMessage(status, raw, lang);
    // Erreurs de validation : phrases réécrites champ par champ dans la langue demandée
    if (lang !== 'fr' && exception instanceof FriendlyValidationException) {
      const translated = friendlyValidation(exception.validationErrors, lang);
      message = translated.message;
      safeExtras.fields = translated.fields;
    }

    response.status(status).json({
      statusCode: status,
      error: (HttpStatus[status] ?? 'Error')
        .toString()
        .toLowerCase()
        .split('_')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' '),
      message,
      errorCode,
      requestId,
      ...safeExtras,
    });
  }

  private normalize(exception: unknown): Normalized {
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') return { status, raw: body, extras: {} };
      const record = { ...(body as Record<string, unknown>) };
      const message = record.message;
      const extras = Object.fromEntries(
        Object.entries(record).filter(
          ([k]) => !RESERVED.has(k) || k === 'errorCode',
        ),
      );
      const raw = Array.isArray(message)
        ? message.map(String).join(' ')
        : typeof message === 'string'
          ? message
          : undefined;
      return { status, raw, extras };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      const mapped = prismaErrorToHttp(exception.code);
      if (mapped) return { status: mapped[0], extras: {}, raw: mapped[1] };
      return { status: HttpStatus.INTERNAL_SERVER_ERROR, extras: {} };
    }

    // Erreurs des intergiciels Express (JSON mal formé, corps trop gros…)
    const candidate = exception as { status?: unknown; statusCode?: unknown };
    const status = Number(candidate?.status ?? candidate?.statusCode);
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      return { status, extras: {} };
    }
    return { status: HttpStatus.INTERNAL_SERVER_ERROR, extras: {} };
  }
}
