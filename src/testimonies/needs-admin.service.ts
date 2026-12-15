import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { slugify } from '../common/utils/slugify';
import { PrismaService } from '../prisma/prisma.service';
import { visibleTeaching } from '../teachings/catalog.service';
import { CreateNeedDto, UpdateNeedDto } from './dto/need.dto';

/** Écart entre deux positions : laisse de la place pour insérer à la main en base. */
const ORDER_STEP = 10;

const needSelect = {
  id: true,
  slug: true,
  label: true,
  labelEn: true,
  shortLabel: true,
  shortLabelEn: true,
  iconKey: true,
  themeId: true,
  sortOrder: true,
  isActive: true,
  theme: {
    select: {
      id: true,
      slug: true,
      name: true,
      isActive: true,
      _count: {
        select: { teachings: { where: { teaching: visibleTeaching() } } },
      },
    },
  },
} as const;

type NeedRow = {
  theme: {
    id: string;
    slug: string;
    name: string;
    isActive: boolean;
    _count: { teachings: number };
  };
} & Record<string, unknown>;

/**
 * `teachingCount` : enseignements visibles du thème lié (c'est ce qui décide si la pastille
 * apparaît chez les fidèles avec `?nonEmpty=true`).
 */
function present<T extends NeedRow>(row: T) {
  const {
    theme: { _count, ...theme },
    ...need
  } = row;
  return { ...need, theme, teachingCount: _count.teachings };
}

/** « Pour ce que vous vivez » : gestion des besoins par le Super Admin. */
@Injectable()
export class NeedsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Tous les besoins (actifs ou non), dans l'ordre d'affichage. */
  async listAll() {
    const rows = await this.prisma.lifeNeed.findMany({
      select: needSelect,
      orderBy: [{ sortOrder: 'asc' }, { shortLabel: 'asc' }],
    });
    return rows.map(present);
  }

  async create(dto: CreateNeedDto, actorId: string) {
    await this.assertTheme(dto.themeId);
    const slug = dto.slug
      ? await this.assertSlugFree(dto.slug)
      : await this.freeSlug(dto.shortLabel);
    const sortOrder = dto.sortOrder ?? (await this.nextSortOrder());
    const need = await this.prisma.lifeNeed.create({
      data: {
        slug,
        label: dto.label,
        labelEn: dto.labelEn ?? null,
        shortLabel: dto.shortLabel,
        shortLabelEn: dto.shortLabelEn ?? null,
        iconKey: dto.iconKey,
        themeId: dto.themeId,
        sortOrder,
        isActive: dto.isActive ?? true,
      },
      select: needSelect,
    });
    await this.audit.log({
      actorId,
      action: 'need.create',
      entityType: 'life_need',
      entityId: need.id,
      data: { slug: need.slug },
    });
    return present(need);
  }

  async update(id: string, dto: UpdateNeedDto, actorId: string) {
    const current = await this.findOrThrow(id);
    if (dto.themeId && dto.themeId !== current.themeId) {
      await this.assertTheme(dto.themeId);
    }
    if (dto.slug && dto.slug !== current.slug) {
      await this.assertSlugFree(dto.slug);
    }
    const need = await this.prisma.lifeNeed.update({
      where: { id },
      data: dto,
      select: needSelect,
    });
    await this.audit.log({
      actorId,
      action: 'need.update',
      entityType: 'life_need',
      entityId: id,
      data: { slug: need.slug, fields: Object.keys(dto) },
    });
    return present(need);
  }

  /** Nouvel ordre : les besoins listés prennent les positions 10, 20, 30… */
  async reorder(ids: string[], actorId: string) {
    const count = await this.prisma.lifeNeed.count({
      where: { id: { in: ids } },
    });
    if (count !== ids.length) {
      throw new BadRequestException(
        'Un des besoins n’existe plus. Actualisez la page et réessayez.',
      );
    }
    await this.prisma.$transaction(
      ids.map((id, index) =>
        this.prisma.lifeNeed.update({
          where: { id },
          data: { sortOrder: (index + 1) * ORDER_STEP },
        }),
      ),
    );
    await this.audit.log({
      actorId,
      action: 'need.reorder',
      entityType: 'life_need',
      data: { ids },
    });
    return this.listAll();
  }

  /**
   * Suppression définitive (comme pour les thèmes) : la pastille disparaît des apps et du site.
   * Aucune autre donnée n'est touchée (le thème et ses messages restent). Préférer
   * isActive=false pour la masquer sans la perdre.
   */
  async remove(id: string, actorId: string) {
    const need = await this.findOrThrow(id);
    await this.prisma.lifeNeed.delete({ where: { id } });
    await this.audit.log({
      actorId,
      action: 'need.delete',
      entityType: 'life_need',
      entityId: id,
      data: { slug: need.slug },
    });
  }

  private async findOrThrow(id: string) {
    const need = await this.prisma.lifeNeed.findUnique({ where: { id } });
    if (!need) {
      throw new NotFoundException(
        'Ce besoin n’existe plus. Actualisez la page.',
      );
    }
    return need;
  }

  private async assertTheme(themeId: string) {
    const theme = await this.prisma.theme.findUnique({
      where: { id: themeId },
      select: { id: true },
    });
    if (!theme) {
      throw new BadRequestException(
        'Ce thème n’existe plus. Choisissez-en un autre dans la liste.',
      );
    }
  }

  private async assertSlugFree(slug: string) {
    const taken = await this.prisma.lifeNeed.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (taken) {
      throw new ConflictException(
        'Cet identifiant est déjà utilisé par un autre besoin. Choisissez-en un autre.',
      );
    }
    return slug;
  }

  /** Slug libre tiré du libellé court : « deuil », puis « deuil-2 », « deuil-3 »… */
  private async freeSlug(shortLabel: string) {
    const base = slugify(shortLabel).slice(0, 55) || 'besoin';
    const taken = new Set(
      (
        await this.prisma.lifeNeed.findMany({
          where: { slug: { startsWith: base } },
          select: { slug: true },
        })
      ).map((n) => n.slug),
    );
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) {
      const candidate = `${base}-${i}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  private async nextSortOrder() {
    const last = await this.prisma.lifeNeed.aggregate({
      _max: { sortOrder: true },
    });
    return (last._max.sortOrder ?? 0) + ORDER_STEP;
  }
}
