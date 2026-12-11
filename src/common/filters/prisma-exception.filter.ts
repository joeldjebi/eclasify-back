import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
} from '@nestjs/common';
import { Response } from 'express';
import { Prisma } from '../../generated/prisma/client';

// Traduit les erreurs Prisma connues en réponses HTTP claires
@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter {
  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();

    const map: Record<string, [HttpStatus, string]> = {
      P2002: [HttpStatus.CONFLICT, 'Cette valeur existe déjà.'],
      P2003: [HttpStatus.BAD_REQUEST, 'Référence invalide.'],
      P2025: [HttpStatus.NOT_FOUND, 'Ressource introuvable.'],
    };
    const [statusCode, message] = map[exception.code] ?? [
      HttpStatus.INTERNAL_SERVER_ERROR,
      'Erreur interne.',
    ];

    response.status(statusCode).json({
      statusCode,
      message,
      error: HttpStatus[statusCode],
    });
  }
}
