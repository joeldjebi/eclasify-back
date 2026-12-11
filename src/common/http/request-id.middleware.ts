import { Logger } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

const logger = new Logger('HTTP');

// Un identifiant accepté depuis l'extérieur ne doit contenir que des caractères sûrs
const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * Donne un identifiant à chaque requête (en-tête X-Request-Id, repris s'il est fourni et sûr),
 * le renvoie dans la réponse et journalise une ligne par requête : méthode, chemin, statut, durée.
 * Retrouver une erreur signalée par un utilisateur devient possible à partir de cet identifiant.
 */
export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const incoming = req.header('x-request-id');
  const id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', id);
  (req as Request & { id?: string }).id = id;

  const start = process.hrtime.bigint();
  res.on('finish', () => {
    // Pas de journal pour la route de santé, appelée en boucle par la supervision
    if (req.originalUrl.endsWith('/health')) return;
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const line = `${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode} ${ms.toFixed(0)}ms rid=${id}`;
    if (res.statusCode >= 500) logger.error(line);
    else if (res.statusCode >= 400) logger.warn(line);
    else logger.log(line);
  });
  next();
}
