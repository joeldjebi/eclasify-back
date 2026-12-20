import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service';
import { paginate } from '../../common/dto/pagination-query.dto';
import { Prisma, TestimonyStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  TestimonyMediaService,
  testimonyMediaSelect,
} from '../../testimonies/testimony-media.service';
import { prayerDisplayName } from '../prayer-rules';
import {
  AdminPrayerTestimoniesQueryDto,
  HidePrayerTestimonyDto,
  ModeratePrayerTestimonyDto,
} from './prayer-testimony.dto';

const adminSelect = {
  id: true,
  text: true, // le texte du TÉMOIGNAGE (destiné à être public) ; jamais celui de la demande
  anonymous: true,
  city: true,
  format: true,
  media: { select: testimonyMediaSelect },
  status: true,
  rejectionReason: true,
  isHidden: true,
  hiddenByAdmin: true,
  hiddenReason: true,
  hiddenAt: true,
  moderatedAt: true,
  submittedAt: true,
  createdAt: true,
  user: { select: { firstName: true } },
  _count: {
    select: {
      intercessors: true,
      reports: { where: { resolvedAt: null } },
    },
  },
} satisfies Prisma.PrayerTestimonySelect;

type AdminRow = Prisma.PrayerTestimonyGetPayload<{
  select: typeof adminSelect;
}>;

const present = (
  t: AdminRow,
  media: Awaited<ReturnType<TestimonyMediaService['presentMedia']>>,
) => ({
  id: t.id,
  text: t.text,
  // Voix ou vidéo : le Super Admin peut l'écouter / la regarder
  format: t.format,
  media,
  anonymous: t.anonymous,
  displayName: prayerDisplayName(t.user.firstName, t.anonymous),
  city: t.city,
  status: t.status,
  rejectionReason: t.rejectionReason,
  hidden: t.isHidden,
  hiddenByAdmin: t.hiddenByAdmin,
  hiddenReason: t.hiddenReason,
  hiddenAt: t.hiddenAt,
  moderatedAt: t.moderatedAt,
  submittedAt: t.submittedAt,
  createdAt: t.createdAt,
  intercessorsCount: t._count.intercessors,
  pendingReports: t._count.reports,
});

/** Super Admin : modération des témoignages d'exaucement consentis (jamais le texte des demandes). */
@Injectable()
export class PrayerTestimonyAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: TestimonyMediaService,
  ) {}

  private async view(t: AdminRow) {
    return present(t, await this.media.presentMedia(t.media));
  }

  async list(query: AdminPrayerTestimoniesQueryDto) {
    // Sans consentement, un témoignage n'est jamais public : il n'est pas modéré
    const where: Prisma.PrayerTestimonyWhereInput = {
      publicConsent: true,
      status: query.status,
      isHidden: query.hidden,
    };
    const sort = query.sort ?? 'submittedAt';
    const order = query.order ?? 'desc';
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.prayerTestimony.findMany({
        where,
        select: adminSelect,
        orderBy: [{ [sort]: order }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.prayerTestimony.count({ where }),
    ]);
    return {
      items: await Promise.all(rows.map((t) => this.view(t))),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  private async consenting(id: string) {
    const t = await this.prisma.prayerTestimony.findFirst({
      where: { id, publicConsent: true },
      select: { id: true, status: true, isHidden: true },
    });
    if (!t) throw new NotFoundException('Témoignage introuvable.');
    return t;
  }

  async moderate(adminId: string, id: string, dto: ModeratePrayerTestimonyDto) {
    const t = await this.consenting(id);
    if (t.status !== TestimonyStatus.PENDING) {
      throw new ConflictException('Ce témoignage a déjà été modéré.');
    }
    const updated = await this.prisma.prayerTestimony.update({
      where: { id },
      data: {
        status: dto.status,
        rejectionReason: dto.status === 'REJECTED' ? dto.reason : null,
        moderatedById: adminId,
        moderatedAt: new Date(),
      },
      select: adminSelect,
    });
    await this.audit.log({
      actorId: adminId,
      action: `prayer_testimony.${dto.status === 'APPROVED' ? 'approve' : 'reject'}`,
      entityType: 'prayer_testimony',
      entityId: id,
      data: dto.reason ? { reason: dto.reason } : undefined,
    });
    return this.view(updated);
  }

  /** Masquer (motif obligatoire) ou rétablir un témoignage approuvé. */
  async setHidden(adminId: string, id: string, dto: HidePrayerTestimonyDto) {
    const t = await this.consenting(id);
    if (t.status !== TestimonyStatus.APPROVED) {
      throw new ConflictException(
        'Seul un témoignage approuvé peut être masqué ou rétabli.',
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      if (!dto.hidden) {
        await tx.prayerTestimonyReport.updateMany({
          where: { testimonyId: id, resolvedAt: null },
          data: { resolvedAt: new Date() },
        });
      }
      return tx.prayerTestimony.update({
        where: { id },
        data: dto.hidden
          ? {
              isHidden: true,
              hiddenByAdmin: true,
              hiddenReason: dto.reason,
              hiddenAt: new Date(),
            }
          : {
              isHidden: false,
              hiddenByAdmin: false,
              hiddenReason: null,
              hiddenAt: null,
            },
        select: adminSelect,
      });
    });
    await this.audit.log({
      actorId: adminId,
      action: dto.hidden ? 'prayer_testimony.hide' : 'prayer_testimony.unhide',
      entityType: 'prayer_testimony',
      entityId: id,
      data: dto.reason ? { reason: dto.reason } : undefined,
    });
    return this.view(updated);
  }
}
