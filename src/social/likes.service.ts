import { Injectable, NotFoundException } from '@nestjs/common';
import { paginate } from '../common/dto/pagination-query.dto';
import { PrismaService } from '../prisma/prisma.service';
import { CatalogService, visibleTeaching } from '../teachings/catalog.service';
import { LikesQueryDto } from './dto/social.dto';

/** « J'aime » des fidèles connectés. */
@Injectable()
export class LikesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogService,
  ) {}

  private async state(userId: string, teachingId: string) {
    const [likeCount, mine] = await Promise.all([
      this.prisma.like.count({ where: { teachingId } }),
      this.prisma.like.count({ where: { teachingId, userId } }),
    ]);
    return { teachingId, likedByMe: mine > 0, likeCount };
  }

  /** Aimer (idempotent). */
  async like(userId: string, teachingId: string) {
    const visible = await this.prisma.teaching.count({
      where: { AND: [visibleTeaching(), { id: teachingId }] },
    });
    if (!visible) throw new NotFoundException('Enseignement introuvable.');
    await this.prisma.like.createMany({
      data: [{ userId, teachingId }],
      skipDuplicates: true,
    });
    return this.state(userId, teachingId);
  }

  /** Ne plus aimer (idempotent). */
  async unlike(userId: string, teachingId: string) {
    await this.prisma.like.deleteMany({ where: { userId, teachingId } });
    return this.state(userId, teachingId);
  }

  /** Mes J'aime, du plus récent au plus ancien (enseignements encore visibles). */
  async list(userId: string, query: LikesQueryDto) {
    const where = { userId, teaching: visibleTeaching() };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.like.findMany({
        where,
        select: { teachingId: true, createdAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...paginate(query),
      }),
      this.prisma.like.count({ where }),
    ]);
    const teachings = await this.catalog.presentVisibleByIds(
      rows.map((r) => r.teachingId),
      userId,
    );
    const items = rows.flatMap((r) => {
      const teaching = teachings.get(r.teachingId);
      return teaching ? [{ ...teaching, likedAt: r.createdAt }] : [];
    });
    return { items, total, page: query.page, limit: query.limit };
  }
}
