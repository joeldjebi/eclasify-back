import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../common/audit/audit.service';
import { Env } from '../../config/env.validation';
import { PaymentProvider as ProviderCode } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DEFAULT_CHANNELS } from './fineopay-psp.adapter';
import { FineoPayPspClient } from './fineopay-psp.client';

export const PSP_NOT_CONFIGURED =
  'FineoPay PSP n’est pas configuré sur le serveur (clé API ou adresse manquante). Configurez-le avant de l’activer dans un pays.';

interface OursRow {
  currency: string;
  ledger: number;
  reserved: number;
}

/** Super Admin : état de la configuration PSP, solde (LECTURE SEULE) et enregistrement MANUEL du webhook. */
@Injectable()
export class PspAdminService {
  private readonly logger = new Logger('FineoPayPspAdmin');

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: FineoPayPspClient,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
  ) {}

  webhookUrl(): string {
    return `${this.config
      .get('PUBLIC_API_URL', { infer: true })
      .replace(/\/+$/, '')}/api/v1/payments/fineopay-psp/webhook`;
  }

  /** Lève une erreur lisible si FineoPay PSP ne peut pas être activé. */
  assertCanActivate() {
    if (!this.client.isConfigured()) {
      throw new BadRequestException(PSP_NOT_CONFIGURED);
    }
  }

  /** Configuration (sans aucun secret) et canaux actifs lus en direct. */
  async status() {
    const configured = this.client.isConfigured();
    let channels: { code: string; name: string; type: string }[] = [];
    let channelsSource: 'live' | 'default' | 'unavailable' = 'unavailable';
    if (
      configured ||
      this.config.get('FINEOPAY_PSP_BASE_URL', { infer: true })
    ) {
      try {
        channels = await this.client.channels();
        channelsSource = 'live';
      } catch {
        channels = DEFAULT_CHANNELS;
        channelsSource = 'default';
      }
    }
    return {
      configured,
      environment: this.client.environment(),
      webhookSecretConfigured: this.client.hasWebhookSecret(),
      webhookUrl: this.webhookUrl(),
      channels,
      channelsSource,
    };
  }

  /** Enregistre le webhook chez FineoPay. Déclenché à la main par le Super Admin, jamais au démarrage. */
  async registerWebhook(actorId: string) {
    this.assertCanActivate();
    const url = this.webhookUrl();
    const result = (await this.client.registerWebhook(url)) as {
      id: unknown;
      webhookUrl: unknown;
    };
    await this.audit.log({
      actorId,
      action: 'payment.psp.webhook_registered',
      entityType: 'PaymentProvider',
      data: { webhookUrl: url },
    });
    return { registered: true, webhookUrl: url, id: result.id ?? null };
  }

  /** Total de nos portefeuilles (BRANCH + PLATFORM) par devise : registre + montants réservés par les retraits en cours. */
  private async ours(): Promise<OursRow[]> {
    return this.prisma.$queryRaw<OursRow[]>`
      SELECT c.currency, COALESCE(l.ledger, 0)::float8 AS ledger, COALESCE(r.reserved, 0)::float8 AS reserved
      FROM (SELECT DISTINCT currency_code AS currency FROM wallets) c
      LEFT JOIN (
        SELECT wl.currency_code AS currency, SUM(le.amount) AS ledger
        FROM ledger_entries le JOIN wallets wl ON wl.id = le.wallet_id
        WHERE wl.owner_type::text IN ('BRANCH', 'PLATFORM') GROUP BY 1
      ) l ON l.currency = c.currency
      LEFT JOIN (
        SELECT wl.currency_code AS currency, SUM(w.amount) AS reserved
        FROM withdrawals w JOIN wallets wl ON wl.id = w.wallet_id
        WHERE w.status::text IN ('REQUESTED', 'APPROVED', 'PROCESSING') GROUP BY 1
      ) r ON r.currency = c.currency`;
  }

  /**
   * Rapprochement en lecture seule : solde FineoPay PSP (`GET /balances`) à côté de notre total.
   * N'est actif que si au moins un pays est en PSP et la clé configurée ; ne lève jamais d'erreur.
   */
  async balance() {
    const pspCountries = await this.prisma.country.count({
      where: { paymentProvider: ProviderCode.FINEOPAY_PSP },
    });
    const configured = this.client.isConfigured();
    if (pspCountries === 0 || !configured) {
      return {
        enabled: false,
        configured,
        pspCountries,
        items: [],
        error: null,
      };
    }
    try {
      const [theirs, ours] = await Promise.all([
        this.client.balances(),
        this.ours(),
      ]);
      const currencies = new Set([
        ...theirs.map((b) => b.currency),
        ...ours.map((o) => o.currency),
      ]);
      const items = [...currencies].sort().map((currency) => {
        const t = theirs.find((b) => b.currency === currency);
        const o = ours.find((x) => x.currency === currency);
        const ourTotal = (o?.ledger ?? 0) + (o?.reserved ?? 0);
        return {
          currency,
          provider: t
            ? {
                available: t.available,
                ledger: t.ledger ?? null,
                updatedAt: t.updatedAt ?? null,
              }
            : null,
          ours: {
            total: ourTotal,
            ledger: o?.ledger ?? 0,
            reserved: o?.reserved ?? 0,
          },
          // Solde FineoPay (disponible) − notre total : positif = FineoPay détient plus que nos registres
          gap: t ? t.available - ourTotal : null,
        };
      });
      return { enabled: true, configured, pspCountries, items, error: null };
    } catch (error) {
      this.logger.warn(`Solde PSP indisponible : ${String(error)}`);
      return {
        enabled: true,
        configured,
        pspCountries,
        items: [],
        error: 'unavailable',
      };
    }
  }
}
