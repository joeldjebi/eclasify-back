import { Injectable, Logger } from '@nestjs/common';

// Fournisseur SMS à choisir (voir docs/08-points-ouverts.md).
// En attendant, les messages sont seulement écrits dans les logs.
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  async send(phone: string, message: string): Promise<void> {
    this.logger.log(
      `[SMS non envoyé — aucun fournisseur] ${phone} : ${message}`,
    );
    return Promise.resolve();
  }
}
