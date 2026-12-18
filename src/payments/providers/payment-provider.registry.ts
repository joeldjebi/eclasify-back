import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../../config/env.validation';
import { PaymentProvider as ProviderCodeEnum } from '../../generated/prisma/client';
import { FineoPayClient } from '../fineopay.client';
import { FineoPayLinkProvider } from './fineopay-link.provider';
import { FineoPayPspProvider } from './fineopay-psp.provider';
import { PaymentProvider } from './payment-provider';

export const DEFAULT_PROVIDER = ProviderCodeEnum.FINEOPAY_LINK;

/** Registre des agrégateurs, par code. Pour en ajouter un : l'implémenter et l'enregistrer ici. */
@Injectable()
export class PaymentProviderRegistry {
  private readonly providers = new Map<ProviderCodeEnum, PaymentProvider>();

  constructor(link: FineoPayLinkProvider, psp?: FineoPayPspProvider) {
    this.register(link);
    if (psp) this.register(psp);
  }

  register(p: PaymentProvider) {
    this.providers.set(p.code, p);
  }

  get(code: ProviderCodeEnum | null | undefined): PaymentProvider {
    const p = this.providers.get(code ?? DEFAULT_PROVIDER);
    if (!p) throw new Error(`Agrégateur inconnu : ${String(code)}`);
    return p;
  }

  /** Agrégateur actif du pays (FINEOPAY_LINK par défaut). */
  forCountry(country: { paymentProvider?: ProviderCodeEnum | null }) {
    return this.get(country.paymentProvider);
  }

  codes(): ProviderCodeEnum[] {
    return [...this.providers.keys()];
  }

  /** Registre réduit à FineoPay Lien : sert aux services construits sans registre (rétrocompatibilité). */
  static legacy(
    client: FineoPayClient,
    config?: ConfigService<Env, true>,
  ): PaymentProviderRegistry {
    return new PaymentProviderRegistry(
      new FineoPayLinkProvider(client, config),
    );
  }
}
