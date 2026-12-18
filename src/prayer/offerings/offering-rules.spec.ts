import {
  PaymentType,
  Prisma,
  ProviderFeesPaidBy,
  ServiceFeeBearer,
} from '../../generated/prisma/client';
import {
  feeBearerFor,
  serviceFeeRateFor,
  DEFAULT_OFFERING_FEE_RATE,
} from '../../payments/service-fee';
import { ServiceFeeService } from '../../payments/service-fee.service';
import { returnPathFor } from '../../payments/return-path';
import { kycTransitionFrom, maskIdNumber } from './intercessor-kyc.service';
import { withdrawBlock } from './intercessor-wallet.service';
import {
  offeringBlock,
  offeringDonorLabel,
  walletAmounts,
} from './offering-rules';

const OFFERING = PaymentType.INTERCESSOR_OFFERING;
const country = (over: Record<string, unknown> = {}) => ({
  seedServiceFeeRate: 5,
  shopServiceFeeRate: 7,
  ticketServiceFeeRate: 10,
  offeringServiceFeeRate: new Prisma.Decimal(5),
  cardOfferingServiceFeeRate: new Prisma.Decimal(5),
  currencyDecimals: 0,
  providerFeesPaidBy: ProviderFeesPaidBy.PLATFORM,
  ...over,
});

describe('frais de service des offrandes', () => {
  const service = new ServiceFeeService({} as never);

  it('5 % par défaut, payés par le fidèle : l’intercesseur reçoit le montant en entier', () => {
    const fee = service.compute(OFFERING, 1000, {}, country(), null);
    expect(fee).toMatchObject({
      rate: 5,
      bearer: ServiceFeeBearer.PAYER,
      price: 1000,
      serviceFee: 50,
      total: 1050,
      net: 1000,
    });
  });

  it('arrondit le frais au franc supérieur', () => {
    const fee = service.compute(OFFERING, 333, {}, country(), null);
    expect(fee.serviceFee).toBe(17); // 16,65 → 17
    expect(fee.total).toBe(350);
    expect(fee.net).toBe(333);
  });

  it('le taux est réglable par pays, avec un taux distinct pour la carte', () => {
    const c = country({
      offeringServiceFeeRate: 3,
      cardOfferingServiceFeeRate: 4,
    });
    expect(serviceFeeRateFor(OFFERING, c, 'mobile_money')).toBe(3);
    expect(serviceFeeRateFor(OFFERING, c, 'card')).toBe(4);
    expect(serviceFeeRateFor(OFFERING, c, null)).toBe(3);
    expect(service.compute(OFFERING, 1000, {}, c, 'card').serviceFee).toBe(40);
  });

  it('retombe sur 5 % si le pays n’a pas de taux', () => {
    expect(
      serviceFeeRateFor(
        OFFERING,
        {
          seedServiceFeeRate: 1,
          shopServiceFeeRate: 1,
          ticketServiceFeeRate: 1,
        },
        null,
      ),
    ).toBe(DEFAULT_OFFERING_FEE_RATE);
  });

  it('le payeur est toujours le fidèle, même si le ministère a un autre choix', () => {
    expect(
      feeBearerFor(OFFERING, { seedFeeBearer: ServiceFeeBearer.ORGANIZATION }),
    ).toBe(ServiceFeeBearer.PAYER);
  });

  it('mode « frais FineoPay payés par le fidèle » : aucun frais de service, comme les semences', () => {
    const fee = service.compute(
      OFFERING,
      1000,
      {},
      country({ providerFeesPaidBy: ProviderFeesPaidBy.PAYER }),
      null,
    );
    expect(fee).toMatchObject({ serviceFee: 0, total: 1000, net: 1000 });
    expect(fee.providerFeesPaidByPayer).toBe(true);
  });

  it('les autres types ne changent pas', () => {
    const c = country();
    expect(serviceFeeRateFor(PaymentType.SEED, c, null)).toBe(5);
    expect(serviceFeeRateFor(PaymentType.PURCHASE, c, null)).toBe(7);
    expect(serviceFeeRateFor(PaymentType.TICKET, c, null)).toBe(10);
  });

  it('page de retour /offrande/retour/<id>, sans toucher aux autres', () => {
    expect(returnPathFor(OFFERING, 'abc')).toBe('/offrande/retour/abc');
    expect(returnPathFor(PaymentType.SEED, 'abc')).toBe('/semer/retour/abc');
    expect(returnPathFor(PaymentType.PURCHASE, 'abc')).toBe(
      '/boutique/retour/abc',
    );
  });
});

describe('éligibilité d’une offrande', () => {
  const ok = {
    requestStatus: 'ANSWERED',
    hasTestimony: true,
    commitment: { endReason: 'ANSWERED' },
    intercessorStatus: 'VERIFIED',
  };

  it('permise : exaucée, témoignée, engagé, profil validé', () => {
    expect(offeringBlock(ok)).toBeNull();
    // un engagement encore actif ou terminé autrement qu'un retrait volontaire reste éligible
    expect(
      offeringBlock({ ...ok, commitment: { endReason: null } }),
    ).toBeNull();
    expect(
      offeringBlock({ ...ok, commitment: { endReason: 'SUSPENDED' } }),
    ).toBeNull();
  });

  it('refusée avant l’exaucement, puis sans témoignage', () => {
    expect(offeringBlock({ ...ok, requestStatus: 'PRAYED' })).toBe(
      'NOT_ANSWERED',
    );
    expect(offeringBlock({ ...ok, requestStatus: 'CLOSED' })).toBe(
      'NOT_ANSWERED',
    );
    expect(offeringBlock({ ...ok, hasTestimony: false })).toBe('NO_TESTIMONY');
  });

  it('refusée à un intercesseur non engagé, retiré ou non validé', () => {
    expect(offeringBlock({ ...ok, commitment: null })).toBe('NOT_COMMITTED');
    expect(
      offeringBlock({ ...ok, commitment: { endReason: 'WITHDRAWN' } }),
    ).toBe('WITHDRAWN');
    expect(offeringBlock({ ...ok, intercessorStatus: 'SUSPENDED' })).toBe(
      'INTERCESSOR_INACTIVE',
    );
    expect(offeringBlock({ ...ok, intercessorStatus: 'PENDING' })).toBe(
      'INTERCESSOR_INACTIVE',
    );
  });

  it('libellé du fidèle : prénom, ou « Un fidèle » si anonyme ou sans prénom', () => {
    expect(offeringDonorLabel('Awa', false)).toBe('Awa');
    expect(offeringDonorLabel('Awa', true)).toBe('Un fidèle');
    expect(offeringDonorLabel(null, false)).toBe('Un fidèle');
    expect(offeringDonorLabel('Awa', true, 'en')).toBe('A believer');
  });
});

describe('retraits et vérification d’identité', () => {
  it('retrait seulement avec un profil validé et une identité vérifiée', () => {
    expect(withdrawBlock('VERIFIED', 'VERIFIED')).toBeNull();
    expect(withdrawBlock('SUSPENDED', 'VERIFIED')).toBe('NOT_VERIFIED');
    expect(withdrawBlock('VERIFIED', null)).toBe('KYC_REQUIRED');
    expect(withdrawBlock('VERIFIED', 'PENDING')).toBe('KYC_PENDING');
    expect(withdrawBlock('VERIFIED', 'REJECTED')).toBe('KYC_REJECTED');
  });

  it('transitions de la vérification : PENDING → VERIFIED/REJECTED, VERIFIED → REJECTED seulement', () => {
    expect(kycTransitionFrom('VERIFIED')).toEqual(['PENDING']);
    expect(kycTransitionFrom('REJECTED')).toEqual(['PENDING', 'VERIFIED']);
    expect(kycTransitionFrom('PENDING')).toBeNull();
    expect(kycTransitionFrom('SUSPENDED')).toBeNull();
  });

  it('masque le numéro de pièce', () => {
    expect(maskIdNumber('CI0012345678')).toMatch(/^•+5678$/);
    expect(maskIdNumber('123')).toBe('••••');
  });

  it('soldes : fonds détenus = registre + réserve, jamais de disponible négatif', () => {
    expect(
      walletAmounts({ ledger: 700, available: 700, reserved: 300 }),
    ).toEqual({
      balance: 1000,
      available: 700,
      pending: 300,
    });
    expect(
      walletAmounts({ ledger: 0, available: -5, reserved: 0 }).available,
    ).toBe(0);
  });
});
