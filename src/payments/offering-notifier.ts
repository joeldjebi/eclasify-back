import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PushNotifyService } from '../push/push-notify.service';
import { formatMoney } from './seed-rules';

/** Notifications push des offrandes aux intercesseurs. N'échoue jamais : un push manqué ne bloque pas un paiement. */
@Injectable()
export class OfferingNotifier {
  private readonly logger = new Logger('OfferingNotifier');

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushNotifyService,
  ) {}

  /** Après le succès d'une offrande : « Vous avez reçu une offrande de … » à l'intercesseur. */
  async afterPayment(paymentId: string): Promise<void> {
    try {
      const p = await this.prisma.payment.findUnique({
        where: { id: paymentId },
        select: {
          amount: true,
          anonymous: true,
          country: { select: { currencySymbol: true } },
          payer: { select: { firstName: true } },
          intercessor: { select: { userId: true } },
        },
      });
      if (!p?.intercessor) return;
      const amount = formatMoney(Number(p.amount), p.country.currencySymbol);
      const name = !p.anonymous ? p.payer?.firstName?.trim() : null;
      await this.push.notifyUsers([p.intercessor.userId], {
        title: 'Offrande reçue',
        body: `Vous avez reçu une offrande de ${amount} de ${name || 'Un fidèle'}.`,
        titleEn: 'Offering received',
        bodyEn: `You have received an offering of ${amount} from ${name || 'A believer'}.`,
        route: 'eclesify://app/intercession/wallet',
        dataType: 'intercession',
      });
    } catch (error) {
      this.logger.warn(`Push d'offrande non envoyé : ${String(error)}`);
    }
  }

  /** À l'intercesseur : décision du Super Admin sur sa vérification d'identité. */
  kycDecision(userId: string, status: 'VERIFIED' | 'REJECTED') {
    const ok = status === 'VERIFIED';
    return this.push
      .notifyUsers([userId], {
        title: ok ? 'Identité vérifiée' : 'Vérification d’identité refusée',
        body: ok
          ? 'Votre identité est vérifiée : vous pouvez retirer vos offrandes.'
          : 'Votre vérification d’identité n’a pas été acceptée. Consultez le motif et renvoyez vos informations.',
        titleEn: ok ? 'Identity verified' : 'Identity check declined',
        bodyEn: ok
          ? 'Your identity is verified: you can now withdraw your offerings.'
          : 'Your identity check was not accepted. Review the reason and submit your details again.',
        route: 'eclesify://app/intercession/wallet',
        dataType: 'intercession',
      })
      .catch(() => undefined);
  }

  /** À l'intercesseur : issue d'une demande de retrait examinée par le Super Admin. */
  withdrawalDecision(
    userId: string,
    outcome: 'APPROVED' | 'PAID' | 'REJECTED' | 'FAILED',
  ) {
    const text = {
      APPROVED: [
        'Retrait approuvé',
        'Votre demande de retrait est approuvée. Le versement va suivre.',
        'Withdrawal approved',
        'Your withdrawal request is approved. The payout will follow.',
      ],
      PAID: [
        'Retrait versé',
        'Votre retrait a été versé sur votre compte Mobile Money.',
        'Withdrawal paid',
        'Your withdrawal was paid to your Mobile Money account.',
      ],
      REJECTED: [
        'Retrait refusé',
        'Votre demande de retrait a été refusée. Le montant est de retour sur votre solde.',
        'Withdrawal declined',
        'Your withdrawal request was declined. The amount is back on your balance.',
      ],
      FAILED: [
        'Retrait en échec',
        'Le versement a échoué. Le montant est de retour sur votre solde.',
        'Withdrawal failed',
        'The payout failed. The amount is back on your balance.',
      ],
    }[outcome];
    return this.push
      .notifyUsers([userId], {
        title: text[0],
        body: text[1],
        titleEn: text[2],
        bodyEn: text[3],
        route: 'eclesify://app/intercession/wallet',
        dataType: 'intercession',
      })
      .catch(() => undefined);
  }
}
