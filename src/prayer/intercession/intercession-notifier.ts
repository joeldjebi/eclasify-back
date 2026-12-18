import { Injectable } from '@nestjs/common';
import { PushNotifyService } from '../../push/push-notify.service';
import { prayerDisplayName } from '../prayer-rules';

/**
 * Notifications push des intercesseurs (français et anglais : l'appareil choisit selon sa langue).
 * Jamais de contenu de prière dans un message.
 */
@Injectable()
export class IntercessionNotifier {
  constructor(private readonly push: PushNotifyService) {}

  /** Au fidèle : un intercesseur s'engage sur son sujet. */
  committed(authorId: string, displayName: string, requestId: string) {
    return this.push.notifyUsers([authorId], {
      title: 'Quelqu’un prie pour vous',
      body: `${displayName} va prier pour votre sujet.`,
      titleEn: 'Someone is praying for you',
      bodyEn: `${displayName} will pray for your request.`,
      route: `eclesify://app/prayer/requests/${requestId}`,
      dataType: 'intercession',
    });
  }

  /** À l'intercesseur : le fidèle a marqué le sujet comme exaucé ou l'a clos. */
  requestEnded(intercessorUserIds: string[], outcome: 'ANSWERED' | 'CLOSED') {
    const answered = outcome === 'ANSWERED';
    return this.push.notifyUsers(intercessorUserIds, {
      title: answered ? 'Prière exaucée' : 'Sujet clos',
      body: answered
        ? 'Un sujet que vous portiez a été exaucé. Rendez grâce !'
        : 'Un sujet que vous portiez a été clos par le fidèle. Merci d’avoir prié.',
      titleEn: answered ? 'Prayer answered' : 'Request closed',
      bodyEn: answered
        ? 'A request you were praying for has been answered. Give thanks!'
        : 'A request you were praying for has been closed by the believer. Thank you for praying.',
      route: 'eclesify://app/intercession/commitments',
      dataType: 'intercession',
    });
  }

  /** Au fidèle : un intercesseur vient de pointer une prière (aucun contenu de prière). */
  prayed(authorId: string, displayName: string, requestId: string) {
    return this.push.notifyUsers([authorId], {
      title: 'On vient de prier pour vous',
      body: `${displayName} a prié pour votre sujet.`,
      titleEn: 'Someone just prayed for you',
      bodyEn: `${displayName} prayed for your request.`,
      route: `eclesify://app/prayer/requests/${requestId}`,
      dataType: 'intercession',
    });
  }

  /** Au fidèle : le Super Admin a publié ou refusé son résumé sur le mur (jamais le texte, ni le motif). */
  wallModerated(
    userId: string,
    action: 'approve' | 'reject',
    requestId: string | null,
  ) {
    const approved = action === 'approve';
    return this.push.notifyUsers([userId], {
      title: approved ? 'Publiée sur le mur' : 'Publication non retenue',
      body: approved
        ? 'Votre demande est sur le mur de prière : d’autres fidèles peuvent prier avec vous.'
        : 'Votre résumé n’a pas été publié sur le mur. Le motif est indiqué dans Mes demandes.',
      titleEn: approved ? 'Posted on the wall' : 'Post not published',
      bodyEn: approved
        ? 'Your request is on the prayer wall: other believers can pray with you.'
        : 'Your summary was not published on the wall. The reason is shown in My requests.',
      route: requestId
        ? `eclesify://app/prayer/requests/${requestId}`
        : 'eclesify://app/prayers',
      dataType: 'intercession',
    });
  }

  /** Aux intercesseurs engagés : le fidèle a supprimé son sujet. */
  requestRemoved(intercessorUserIds: string[]) {
    return this.push.notifyUsers(intercessorUserIds, {
      title: 'Sujet retiré',
      body: 'Le fidèle a retiré son sujet de prière. Merci d’avoir prié.',
      titleEn: 'Request removed',
      bodyEn:
        'The believer has removed their prayer request. Thank you for praying.',
      route: 'eclesify://app/intercession/commitments',
      dataType: 'intercession',
    });
  }

  /** À l'intercesseur : le fidèle a écrit un témoignage d'exaucement (jamais le texte dans le push). */
  testimonyShared(
    userId: string,
    commitmentId: string,
    firstName: string | null | undefined,
    anonymous: boolean,
  ) {
    const fr = prayerDisplayName(firstName, anonymous, 'fr');
    const en = prayerDisplayName(firstName, anonymous, 'en');
    return this.push.notifyUsers([userId], {
      title: 'Un témoignage pour vous',
      body: `${fr} a témoigné : sa prière a été exaucée.`,
      titleEn: 'A testimony for you',
      bodyEn: `${en} shared a testimony: their prayer was answered.`,
      route: `eclesify://app/intercession/commitments/${commitmentId}`,
      dataType: 'intercession',
    });
  }

  /** À l'intercesseur : c'est l'heure d'un créneau. */
  reminder(userId: string, commitmentId: string) {
    return this.push.notifyUsers([userId], {
      title: 'C’est l’heure de prier',
      body: 'Prenez un moment pour porter votre sujet de prière.',
      titleEn: 'Time to pray',
      bodyEn: 'Take a moment to lift up your prayer request.',
      route: `eclesify://app/intercession/commitments/${commitmentId}`,
      dataType: 'intercession',
    });
  }

  /** À l'intercesseur : décision du Super Admin sur son profil. */
  profileDecision(
    userId: string,
    status: 'VERIFIED' | 'REJECTED' | 'SUSPENDED',
  ) {
    const text = {
      VERIFIED: [
        'Profil d’intercesseur validé',
        'Vous pouvez maintenant porter des sujets de prière.',
        'Intercessor profile approved',
        'You can now take on prayer requests.',
      ],
      REJECTED: [
        'Profil d’intercesseur non retenu',
        'Votre candidature n’a pas été retenue. Consultez votre profil.',
        'Intercessor profile not approved',
        'Your application was not approved. Check your profile.',
      ],
      SUSPENDED: [
        'Profil d’intercesseur suspendu',
        'Votre profil est suspendu. Consultez votre profil.',
        'Intercessor profile suspended',
        'Your profile is suspended. Check your profile.',
      ],
    }[status];
    return this.push.notifyUsers([userId], {
      title: text[0],
      body: text[1],
      titleEn: text[2],
      bodyEn: text[3],
      route: 'eclesify://app/intercession/profile',
      dataType: 'intercession',
    });
  }
}
