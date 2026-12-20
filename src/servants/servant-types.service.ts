import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { AppLanguage } from '../common/i18n/language';
import { slugify } from '../common/utils/slugify';
import { Prisma, VerificationStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateServantTypeDto, UpdateServantTypeDto } from './dto/servant.dto';

/** Écart entre deux positions : laisse de la place pour insérer à la main en base. */
const ORDER_STEP = 10;

export const servantTypeSelect = {
  id: true,
  slug: true,
  name: true,
  nameEn: true,
  namePlural: true,
  namePluralEn: true,
  iconKey: true,
} satisfies Prisma.ServantTypeSelect;

type TypeRow = Prisma.ServantTypeGetPayload<{
  select: typeof servantTypeSelect;
}>;

/** Type tel que vu par les fidèles, dans leur langue. */
export function presentType(t: TypeRow, lang: AppLanguage) {
  const en = lang === 'en';
  return {
    id: t.id,
    slug: t.slug,
    name: (en && t.nameEn) || t.name,
    namePlural: (en && t.namePluralEn) || t.namePlural,
    iconKey: t.iconKey,
  };
}

/** Types de serviteurs : liste publique et gestion par le Super Admin. */
@Injectable()
export class ServantTypesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** `GET /servant-types` : types actifs, dans l'ordre choisi, avec le nombre de serviteurs validés. */
  async listPublic(lang: AppLanguage, nonEmpty = false) {
    const rows = await this.prisma.servantType.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        ...servantTypeSelect,
        _count: {
          select: {
            profiles: { where: { status: VerificationStatus.VERIFIED } },
          },
        },
      },
    });
    return rows
      .filter((r) => !nonEmpty || r._count.profiles > 0)
      .map(({ _count, ...t }) => ({
        ...presentType(t, lang),
        count: _count.profiles,
      }));
  }

  /* ───────── Super Admin ───────── */

  /** Tous les types (actifs ou non), avec le nombre de profils par statut. */
  async listAll() {
    const [rows, groups] = await Promise.all([
      this.prisma.servantType.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.servantProfile.groupBy({
        by: ['typeId', 'status'],
        _count: { _all: true },
      }),
    ]);
    return rows.map((t) => {
      const counts = { PENDING: 0, VERIFIED: 0, REJECTED: 0, SUSPENDED: 0 };
      for (const g of groups) {
        if (g.typeId === t.id) counts[g.status] = g._count._all;
      }
      return {
        ...t,
        counts,
        total: Object.values(counts).reduce((a, b) => a + b, 0),
      };
    });
  }

  async create(dto: CreateServantTypeDto, actorId: string) {
    const slug = dto.slug
      ? await this.assertSlugFree(dto.slug)
      : await this.freeSlug(dto.name);
    const type = await this.prisma.servantType.create({
      data: {
        slug,
        name: dto.name,
        nameEn: dto.nameEn || null,
        namePlural: dto.namePlural,
        namePluralEn: dto.namePluralEn || null,
        iconKey: dto.iconKey,
        sortOrder: dto.sortOrder ?? (await this.nextSortOrder()),
        isActive: dto.isActive ?? true,
      },
    });
    await this.audit.log({
      actorId,
      action: 'servant_type.create',
      entityType: 'servant_type',
      entityId: type.id,
      data: { slug },
    });
    return this.one(type.id);
  }

  async update(id: string, dto: UpdateServantTypeDto, actorId: string) {
    await this.findOrThrow(id);
    await this.prisma.servantType.update({
      where: { id },
      data: {
        ...dto,
        nameEn: dto.nameEn === undefined ? undefined : dto.nameEn || null,
        namePluralEn:
          dto.namePluralEn === undefined ? undefined : dto.namePluralEn || null,
      },
    });
    await this.audit.log({
      actorId,
      action: 'servant_type.update',
      entityType: 'servant_type',
      entityId: id,
      data: { fields: Object.keys(dto) },
    });
    return this.one(id);
  }

  /** Nouvel ordre : les types listés prennent les positions 10, 20, 30… */
  async reorder(ids: string[], actorId: string) {
    const count = await this.prisma.servantType.count({
      where: { id: { in: ids } },
    });
    if (count !== ids.length) {
      throw new BadRequestException(
        'Un des types n’existe plus. Actualisez la page et réessayez.',
      );
    }
    await this.prisma.$transaction(
      ids.map((id, index) =>
        this.prisma.servantType.update({
          where: { id },
          data: { sortOrder: (index + 1) * ORDER_STEP },
        }),
      ),
    );
    await this.audit.log({
      actorId,
      action: 'servant_type.reorder',
      entityType: 'servant_type',
      data: { ids },
    });
    return this.listAll();
  }

  /** Suppression refusée tant qu'un profil utilise le type : le désactiver à la place. */
  async remove(id: string, actorId: string) {
    const type = await this.findOrThrow(id);
    const used = await this.prisma.servantProfile.count({
      where: { typeId: id },
    });
    if (used > 0) {
      throw new ConflictException(
        `${used} profil(s) utilisent ce type : désactivez-le plutôt que de le supprimer.`,
      );
    }
    await this.prisma.servantType.delete({ where: { id } });
    await this.audit.log({
      actorId,
      action: 'servant_type.delete',
      entityType: 'servant_type',
      entityId: id,
      data: { slug: type.slug },
    });
  }

  private async one(id: string) {
    const all = await this.listAll();
    return all.find((t) => t.id === id)!;
  }

  private async findOrThrow(id: string) {
    const type = await this.prisma.servantType.findUnique({ where: { id } });
    if (!type) {
      throw new NotFoundException('Ce type n’existe plus. Actualisez la page.');
    }
    return type;
  }

  private async assertSlugFree(slug: string) {
    const taken = await this.prisma.servantType.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (taken) {
      throw new ConflictException(
        'Cet identifiant est déjà utilisé par un autre type. Choisissez-en un autre.',
      );
    }
    return slug;
  }

  private async freeSlug(name: string) {
    const base = slugify(name).slice(0, 55) || 'type';
    const taken = new Set(
      (
        await this.prisma.servantType.findMany({
          where: { slug: { startsWith: base } },
          select: { slug: true },
        })
      ).map((t) => t.slug),
    );
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) {
      if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
    }
  }

  private async nextSortOrder() {
    const last = await this.prisma.servantType.aggregate({
      _max: { sortOrder: true },
    });
    return (last._max.sortOrder ?? 0) + ORDER_STEP;
  }
}
