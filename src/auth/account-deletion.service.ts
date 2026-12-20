import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../common/audit/audit.service';
import { DELETED_COMMENT_BODY } from '../comments/comment-rules';
import { Env, NodeEnv } from '../config/env.validation';
import {
  BranchRoleType,
  CommentStatus,
  Prisma,
  TeachingStatus,
  UserStatus,
  VerificationStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { DeleteAccountDto, DeletionReason } from './dto/account.dto';
import { OtpService } from './otp.service';
import { verifyPassword } from './password';

/** Prénom affiché pour un compte supprimé (enseignements, retraits, journal). */
export const DELETED_USER_NAME = 'Compte supprimé';

const fileKeysSelect = {
  id: true,
  originalPath: true,
  streamPath: true,
  videoPath: true,
  thumbnailPath: true,
  thumbnailSquarePath: true,
  hlsPrefix: true,
  downloadPath: true,
} satisfies Prisma.MediaFileSelect;
type FileRow = Prisma.MediaFileGetPayload<{ select: typeof fileKeysSelect }>;

/** Fréquence de la tâche qui anonymise les comptes arrivés au terme du délai de grâce. */
const SWEEP_INTERVAL_MS = 60 * 60_000;

/**
 * Suppression de compte (App Store 5.1.1(v), Google Play).
 *
 * Choix retenu : anonymisation + suppression logique, en deux temps.
 * 1. Demande confirmée (code SMS ou mot de passe) : par défaut, la suppression est programmée
 *    dans ACCOUNT_DELETION_GRACE_DAYS jours (`deletionScheduledAt`) et toutes les sessions sont
 *    fermées. Se reconnecter pendant ce délai annule la demande. Avec `immediate: true`
 *    (« Supprimer immédiatement »), l'anonymisation a lieu tout de suite.
 * 2. Anonymisation (immédiate ou par la tâche horaire) : la ligne `users` est gardée, vidée de
 *    toute donnée personnelle (nom, numéro, e-mail, mot de passe, photo, bio), statut DELETED.
 *    Le numéro et l'e-mail redeviennent libres pour un nouveau compte. Sont supprimés : sessions,
 *    J'aime, abonnements, reprises de lecture, J'aime de commentaires, signalements, codes,
 *    rôles d'équipe, photo et fichiers personnels. Les commentaires deviennent « Commentaire
 *    supprimé » (sans auteur visible). Les paiements et le registre sont conservés (comptabilité
 *    des églises) mais sans numéro ni message ; ils restent liés à la ligne anonyme.
 *
 * Refus (409) : Super Admin, ou seul administrateur (ORG_ADMIN) d'une organisation.
 */
@Injectable()
export class AccountDeletionService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(AccountDeletionService.name);
  private timer?: NodeJS.Timeout;
  private firstRun?: NodeJS.Timeout;
  private sweeping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly otp: OtpService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // ── Tâche périodique ────────────────────────

  onApplicationBootstrap() {
    // Pas de tâche de fond pendant les tests (appel direct de processDue)
    if (this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Test) return;
    const run = () => void this.processDue().catch(() => undefined);
    this.firstRun = setTimeout(run, 60_000);
    this.firstRun.unref();
    this.timer = setInterval(run, SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.firstRun) clearTimeout(this.firstRun);
    if (this.timer) clearInterval(this.timer);
  }

  /** Anonymise les comptes dont le délai de grâce est écoulé ; renvoie leur nombre. */
  async processDue(now = new Date()): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    let done = 0;
    try {
      const due = await this.prisma.user.findMany({
        where: {
          status: UserStatus.ACTIVE,
          deletionScheduledAt: { lte: now },
        },
        select: { id: true },
        take: 200,
      });
      for (const { id } of due) {
        try {
          await this.assertDeletable(id);
          await this.anonymize(id, { trigger: 'scheduled' });
          done++;
        } catch (error) {
          // Ex : devenu seul administrateur entre-temps. La demande reste en attente.
          const reason = error instanceof Error ? error.message : String(error);
          this.logger.warn(
            `Suppression programmée reportée (${id}) : ${reason}`,
          );
          await this.audit
            .log({
              action: 'account.deletion_blocked',
              entityType: 'user',
              entityId: id,
              data: { reason: reason.slice(0, 300) },
            })
            .catch(() => undefined);
        }
      }
      if (done > 0) this.logger.log(`${done} compte(s) anonymisé(s)`);
      return done;
    } finally {
      this.sweeping = false;
    }
  }

  // ── Demande et confirmation ─────────────────

  /**
   * Étape 1 : vérifie que le compte peut être supprimé, puis envoie un code par SMS
   * (compte avec numéro) ; sinon le mot de passe sera demandé.
   */
  async request(userId: string) {
    await this.assertDeletable(userId);
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { phone: true, passwordHash: true },
    });
    const graceDays = this.graceDays;
    if (user.phone) {
      const { retryAfterSec, codeLength } = await this.otp.send(
        user.phone,
        'deletion',
      );
      return {
        method: 'code' as const,
        phone: user.phone,
        retryAfterSec,
        codeLength,
        passwordAllowed: user.passwordHash !== null,
        graceDays,
      };
    }
    if (user.passwordHash) {
      return { method: 'password' as const, graceDays };
    }
    throw new BadRequestException(
      'Ajoutez un numéro de téléphone ou un mot de passe pour confirmer la suppression.',
    );
  }

  /** Étape 2 : confirme avec le code SMS ou le mot de passe, puis programme ou exécute. */
  async confirm(userId: string, dto: DeleteAccountDto) {
    await this.assertDeletable(userId);
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { phone: true, passwordHash: true },
    });

    if (dto.password !== undefined) {
      const ok =
        user.passwordHash !== null &&
        (await verifyPassword(dto.password, user.passwordHash));
      if (!ok) throw new UnauthorizedException('Mot de passe incorrect.');
    } else if (dto.code !== undefined) {
      const ok =
        user.phone !== null && (await this.otp.verify(user.phone, dto.code));
      if (!ok) throw new UnauthorizedException('Code invalide ou expiré.');
    } else {
      throw new BadRequestException(
        'Saisissez le code reçu par SMS ou votre mot de passe.',
      );
    }

    if (dto.immediate) {
      await this.anonymize(userId, {
        reason: dto.reason,
        trigger: 'immediate',
      });
      return { status: 'deleted' as const, deletionScheduledAt: null };
    }

    const deletionScheduledAt = new Date(
      Date.now() + this.graceDays * 86_400_000,
    );
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { deletionScheduledAt },
      }),
      // Déconnexion de tous les appareils
      this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    await this.audit.log({
      actorId: userId,
      action: 'account.deletion_schedule',
      entityType: 'user',
      entityId: userId,
      data: { reason: dto.reason ?? null, graceDays: this.graceDays },
    });
    return { status: 'scheduled' as const, deletionScheduledAt };
  }

  /** Annule une suppression programmée (reconnexion, ou bouton « Annuler »). Renvoie true si annulée. */
  async cancel(userId: string, via: string): Promise<boolean> {
    const { count } = await this.prisma.user.updateMany({
      where: {
        id: userId,
        status: UserStatus.ACTIVE,
        deletionScheduledAt: { not: null },
      },
      data: { deletionScheduledAt: null },
    });
    if (count > 0) {
      await this.audit.log({
        actorId: userId,
        action: 'account.deletion_cancel',
        entityType: 'user',
        entityId: userId,
        data: { via },
      });
    }
    return count > 0;
  }

  private get graceDays(): number {
    return this.config.get('ACCOUNT_DELETION_GRACE_DAYS', { infer: true });
  }

  // ── Règles ──────────────────────────────────

  /** Organisations dont l'utilisateur est le seul administrateur actif. */
  async soleAdminOrganizations(userId: string) {
    const roles = await this.prisma.branchRole.findMany({
      where: { userId, role: BranchRoleType.ORG_ADMIN },
      select: {
        branch: {
          select: { organization: { select: { id: true, name: true } } },
        },
      },
    });
    const orgs = new Map(
      roles.map((r) => [r.branch.organization.id, r.branch.organization]),
    );
    const sole: { id: string; name: string }[] = [];
    for (const org of orgs.values()) {
      const other = await this.prisma.branchRole.findFirst({
        where: {
          role: BranchRoleType.ORG_ADMIN,
          userId: { not: userId },
          branch: { organizationId: org.id },
          // Un autre administrateur lui-même en cours de suppression ne compte pas
          user: { status: UserStatus.ACTIVE, deletionScheduledAt: null },
        },
        select: { id: true },
      });
      if (!other) sole.push(org);
    }
    return sole;
  }

  /** 409 si le compte ne peut pas être supprimé (Super Admin, seul administrateur). */
  async assertDeletable(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { isSuperAdmin: true },
    });
    if (user.isSuperAdmin) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'SUPER_ADMIN',
        message:
          'Le compte Super Admin ne peut pas être supprimé depuis l’application.',
      });
    }
    // Offrandes reçues : le solde (et les retraits en cours) doit être retiré avant la suppression
    const wallet = await this.prisma.wallet.findFirst({
      where: { intercessor: { userId } },
      select: { id: true },
    });
    if (wallet) {
      const [ledger, reserved] = await Promise.all([
        this.prisma.ledgerEntry.aggregate({
          where: { walletId: wallet.id },
          _sum: { amount: true },
        }),
        this.prisma.withdrawal.aggregate({
          where: {
            walletId: wallet.id,
            status: { in: ['REQUESTED', 'APPROVED', 'PROCESSING'] },
          },
          _sum: { amount: true },
        }),
      ]);
      if (
        Number(ledger._sum.amount ?? 0) + Number(reserved._sum.amount ?? 0) >
        0
      ) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: 'INTERCESSOR_BALANCE',
          message:
            'Votre portefeuille d’intercesseur contient encore un solde. Retirez-le avant de supprimer votre compte.',
        });
      }
    }
    const organizations = await this.soleAdminOrganizations(userId);
    if (organizations.length > 0) {
      const names = organizations.map((o) => o.name).join(', ');
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'SOLE_ORG_ADMIN',
        message: `Vous êtes le seul administrateur de : ${names}. Nommez d’abord un autre administrateur (Équipe → Ajouter un membre), puis réessayez.`,
        organizations,
      });
    }
  }

  // ── Anonymisation ───────────────────────────

  /**
   * Ce qui concerne le serviteur de Dieu : ses abonnements et signalements, son identité (pièce,
   * selfie) et son profil sont supprimés ; sa chaîne, s'il en a une, est suspendue et anonymisée,
   * ses enseignements archivés (ils ne sont plus visibles nulle part) et ses fichiers purgés.
   * Renvoie les clés de stockage à supprimer une fois la transaction enregistrée.
   */
  private async removeServantData(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<string[]> {
    // Ce que le compte a fait en tant que fidèle
    await tx.servantFollow.deleteMany({ where: { userId } });
    await tx.servantReport.deleteMany({ where: { reporterId: userId } });
    await tx.teachingReport.deleteMany({ where: { reporterId: userId } });

    const profile = await tx.servantProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        channelOrganizationId: true,
        kyc: { select: { selfie: { select: fileKeysSelect } } },
      },
    });
    if (!profile) return [];
    const files: FileRow[] = [];
    if (profile.kyc?.selfie) files.push(profile.kyc.selfie);

    const channelId = profile.channelOrganizationId;
    if (channelId) {
      // Chaîne : masquée, anonymisée ; contenus archivés et détachés de leurs fichiers
      await tx.organization.update({
        where: { id: channelId },
        data: {
          verificationStatus: VerificationStatus.SUSPENDED,
          name: DELETED_USER_NAME,
          description: null,
          logoMediaId: null,
        },
      });
      await tx.teaching.updateMany({
        where: { branch: { organizationId: channelId } },
        data: { status: TeachingStatus.ARCHIVED, mediaId: null, coverId: null },
      });
      await tx.series.updateMany({
        where: { branch: { organizationId: channelId } },
        data: { coverId: null },
      });
      files.push(
        ...(await tx.mediaFile.findMany({
          where: { organizationId: channelId },
          select: fileKeysSelect,
        })),
      );
    }
    // Profil : supprimé avec son identité (ServantKyc), ses abonnés et les signalements reçus
    await tx.servantProfile.delete({ where: { id: profile.id } });
    if (files.length > 0) {
      await tx.mediaFile.deleteMany({
        where: { id: { in: files.map((f) => f.id) } },
      });
    }
    return files.flatMap((m) =>
      [
        m.originalPath,
        m.streamPath,
        m.videoPath,
        m.thumbnailPath,
        m.thumbnailSquarePath,
        m.downloadPath,
        m.hlsPrefix,
      ].filter((p): p is string => !!p),
    );
  }

  /** Efface les données personnelles du compte (voir la description de la classe). */
  async anonymize(
    userId: string,
    opts: { reason?: DeletionReason; trigger: 'immediate' | 'scheduled' },
  ) {
    const files = await this.prisma.$transaction(
      async (tx) => {
        const user = await tx.user.findUniqueOrThrow({
          where: { id: userId },
          select: {
            status: true,
            phone: true,
            email: true,
            avatarMediaId: true,
          },
        });
        if (user.status === UserStatus.DELETED) return [];

        // Sessions
        await tx.refreshToken.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await tx.refreshToken.deleteMany({ where: { userId } });

        // Activité personnelle
        await tx.like.deleteMany({ where: { userId } });
        await tx.follow.deleteMany({
          where: { OR: [{ userId }, { preacherId: userId }] },
        });
        await tx.playbackProgress.deleteMany({ where: { userId } });
        await tx.commentReport.deleteMany({ where: { userId } });

        // J'aime de commentaires, puis recalcul des compteurs concernés
        const liked = await tx.commentLike.findMany({
          where: { userId },
          select: { commentId: true },
        });
        await tx.commentLike.deleteMany({ where: { userId } });
        if (liked.length > 0) {
          await tx.$executeRaw`
            UPDATE comments c SET like_count = (
              SELECT COUNT(*)::int FROM comment_likes l WHERE l.comment_id = c.id
            ) WHERE c.id IN (${uuidList(liked.map((l) => l.commentId))})`;
        }

        // Commentaires : « Commentaire supprimé », texte effacé
        const comments = await tx.comment.findMany({
          where: { userId },
          select: { id: true, parentId: true },
        });
        if (comments.length > 0) {
          const ids = comments.map((c) => c.id);
          await tx.comment.updateMany({
            where: { userId },
            data: {
              status: CommentStatus.DELETED,
              body: DELETED_COMMENT_BODY,
              isPinned: false,
              editedAt: null,
              hiddenReason: null,
            },
          });
          await tx.commentReport.updateMany({
            where: { commentId: { in: ids }, resolvedAt: null },
            data: { resolvedAt: new Date() },
          });
          const parents = [
            ...new Set(
              comments.map((c) => c.parentId).filter((p) => p !== null),
            ),
          ];
          if (parents.length > 0) {
            await tx.$executeRaw`
              UPDATE comments c SET reply_count = (
                SELECT COUNT(*)::int FROM comments r
                WHERE r.parent_id = c.id AND r.status = 'VISIBLE'
              ) WHERE c.id IN (${uuidList(parents)})`;
          }
        }

        // Statistiques anonymes : le lien vers la personne est retiré
        await tx.listen.updateMany({
          where: { userId },
          data: { userId: null },
        });
        await tx.qualifiedListen.updateMany({
          where: { userId },
          data: { userId: null },
        });
        await tx.share.updateMany({
          where: { userId },
          data: { userId: null },
        });
        await tx.shareOpen.updateMany({
          where: { userId },
          data: { userId: null },
        });

        // Paiements gardés pour la comptabilité, sans numéro ni message
        await tx.payment.updateMany({
          where: { payerId: userId },
          data: { payerPhone: null, message: null },
        });

        // Demandes de prière et publications du mur : supprimées avec le compte
        await tx.prayerWallPost.deleteMany({ where: { userId } });
        // Intercesseurs engagés sur ses demandes : l'historique reste, l'engagement se termine
        await tx.intercessorCommitment.updateMany({
          where: { status: 'ACTIVE', request: { is: { userId } } },
          data: {
            status: 'COMPLETED',
            endedAt: new Date(),
            endReason: 'REQUEST_DELETED',
          },
        });
        // Témoignages d'exaucement, y compris ceux dont la demande a été purgée
        await tx.prayerTestimony.deleteMany({ where: { userId } });
        await tx.prayerRequest.deleteMany({ where: { userId } });
        await tx.prayerQuotaEvent.deleteMany({ where: { userId } });
        // Profil d'intercesseur (engagements, pointages) et signalements faits par le compte
        await tx.intercessorReport.deleteMany({
          where: { reporterId: userId },
        });
        // Vérification d'identité (numéro de pièce, selfie) : toujours effacée. Un profil qui a reçu des
        // offrandes est gardé (registre) mais anonymisé et suspendu ; sinon il est supprimé.
        const profile = await tx.intercessorProfile.findUnique({
          where: { userId },
          select: {
            id: true,
            wallet: { select: { id: true } },
            _count: { select: { payments: true } },
          },
        });
        if (profile) {
          await tx.intercessorKyc.deleteMany({
            where: { intercessorId: profile.id },
          });
          if (profile.wallet || profile._count.payments > 0) {
            await tx.intercessorCommitment.updateMany({
              where: { intercessorId: profile.id, status: 'ACTIVE' },
              data: {
                status: 'WITHDRAWN',
                endedAt: new Date(),
                endReason: 'SUSPENDED',
              },
            });
            await tx.intercessorProfile.update({
              where: { id: profile.id },
              data: {
                displayName: DELETED_USER_NAME,
                bio: '',
                photoUrl: null,
                organizationId: null,
                status: 'SUSPENDED',
                suspendedAt: new Date(),
                verificationNote: null,
              },
            });
          } else {
            await tx.intercessorProfile.delete({ where: { id: profile.id } });
          }
        }

        // Serviteur de Dieu : identité, abonnements, signalements, profil et chaîne
        const servantFiles = await this.removeServantData(tx, userId);

        // Rôles d'équipe, codes
        await tx.branchRole.deleteMany({ where: { userId } });
        await tx.recoveryCode.deleteMany({ where: { userId } });
        if (user.email) {
          await tx.emailCode.deleteMany({ where: { email: user.email } });
        }
        await tx.emailCode.deleteMany({ where: { userId } });
        if (user.phone) {
          await tx.otpCode.deleteMany({ where: { phone: user.phone } });
        }

        // Fichiers personnels : la photo, et les fichiers sans organisation non utilisés ailleurs
        const media = await tx.mediaFile.findMany({
          where: {
            OR: [
              ...(user.avatarMediaId ? [{ id: user.avatarMediaId }] : []),
              {
                uploadedById: userId,
                organizationId: null,
                teachingsMedia: { none: {} },
                teachingsCover: { none: {} },
                seriesCover: { none: {} },
                documents: { none: {} },
                logoOf: { is: null },
              },
            ],
          },
          select: {
            id: true,
            originalPath: true,
            streamPath: true,
            videoPath: true,
            thumbnailPath: true,
            thumbnailSquarePath: true,
            hlsPrefix: true,
            downloadPath: true,
          },
        });

        // Le compte lui-même : plus aucune donnée personnelle
        await tx.user.update({
          where: { id: userId },
          data: {
            status: UserStatus.DELETED,
            deletedAt: new Date(),
            deletionScheduledAt: null,
            phone: null,
            contactPhone: null,
            email: null,
            passwordHash: null,
            firstName: DELETED_USER_NAME,
            lastName: null,
            avatarUrl: null,
            avatarMediaId: null,
            preacherTitle: null,
            bio: null,
            isSuperAdmin: false,
          },
        });
        if (media.length > 0) {
          await tx.mediaFile.deleteMany({
            where: { id: { in: media.map((m) => m.id) } },
          });
        }
        const mediaKeys = media.flatMap((m) =>
          [
            m.originalPath,
            m.streamPath,
            m.videoPath,
            m.thumbnailPath,
            m.thumbnailSquarePath,
            m.downloadPath,
            // Dossier HLS : supprimé en entier (clé terminée par « / »)
            m.hlsPrefix,
          ].filter((p): p is string => !!p),
        );
        return [...mediaKeys, ...servantFiles];
      },
      { timeout: 30_000 },
    );

    // Fichiers : après l'enregistrement (un échec n'empêche pas l'anonymisation)
    for (const key of files) {
      const removal = key.endsWith('/')
        ? this.storage.deletePrefix(key)
        : this.storage.delete(key);
      await removal.catch((error: unknown) => {
        this.logger.warn(
          `Fichier d'un compte supprimé non effacé (${key}) : ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }

    // Journal sans donnée personnelle
    await this.audit.log({
      action: 'account.delete',
      entityType: 'user',
      entityId: userId,
      data: {
        trigger: opts.trigger,
        reason: opts.reason ?? null,
        filesDeleted: files.length,
      },
    });
  }
}

/** Liste SQL d'identifiants uuid : 'a'::uuid, 'b'::uuid… */
function uuidList(ids: string[]) {
  return Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
}
