import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { AppLanguage } from '../common/i18n/language';
import { localizeName } from '../common/i18n/reference-data';
import { PrismaService } from '../prisma/prisma.service';
import { visibleTeaching } from '../teachings/catalog.service';
import { CreateThemeDto, UpdateThemeDto } from './dto/theme.dto';

const themeSelect = {
  id: true,
  slug: true,
  name: true,
  nameEn: true,
  iconKey: true,
  sortOrder: true,
  isActive: true,
} as const;

/** Thèmes de besoin : liste publique (app) et gestion par le Super Admin. */
@Injectable()
export class ThemesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Thèmes actifs, avec le nombre d'enseignements visibles de chacun.
   * [nonEmpty] : seulement les thèmes qui ont au moins un enseignement visible
   * (publié, non masqué, ministère vérifié, média prêt).
   * `name` est dans la langue de la requête (français si la traduction manque).
   */
  async listPublic(nonEmpty = false, lang: AppLanguage = 'fr') {
    const rows = await this.prisma.theme.findMany({
      where: {
        isActive: true,
        ...(nonEmpty
          ? { teachings: { some: { teaching: visibleTeaching() } } }
          : {}),
      },
      select: {
        id: true,
        slug: true,
        name: true,
        nameEn: true,
        iconKey: true,
        _count: {
          select: { teachings: { where: { teaching: visibleTeaching() } } },
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return rows.map(({ _count, ...t }) => ({
      ...localizeName(t, lang),
      teachingCount: _count.teachings,
    }));
  }

  /** Tous les thèmes (actifs ou non), avec le nombre d'enseignements rattachés. */
  async listAll() {
    const rows = await this.prisma.theme.findMany({
      select: { ...themeSelect, _count: { select: { teachings: true } } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return rows.map(({ _count, ...t }) => ({
      ...t,
      teachingCount: _count.teachings,
    }));
  }

  async create(dto: CreateThemeDto, actorId: string) {
    const theme = await this.prisma.theme.create({
      data: {
        ...dto,
        name: dto.name.trim(),
        nameEn: dto.nameEn?.trim() || null,
      },
      select: themeSelect,
    });
    await this.audit.log({
      actorId,
      action: 'theme.create',
      entityType: 'theme',
      entityId: theme.id,
      data: { slug: theme.slug },
    });
    return theme;
  }

  async update(id: string, dto: UpdateThemeDto, actorId: string) {
    await this.findOrThrow(id);
    const theme = await this.prisma.theme.update({
      where: { id },
      data: {
        ...dto,
        name: dto.name?.trim(),
        nameEn:
          dto.nameEn === undefined ? undefined : dto.nameEn?.trim() || null,
      },
      select: themeSelect,
    });
    await this.audit.log({
      actorId,
      action: 'theme.update',
      entityType: 'theme',
      entityId: id,
      data: { fields: Object.keys(dto) },
    });
    return theme;
  }

  /** Supprime le thème (il est retiré des enseignements). Préférer isActive=false pour le masquer. */
  async remove(id: string, actorId: string) {
    const theme = await this.findOrThrow(id);
    await this.prisma.theme.delete({ where: { id } });
    await this.audit.log({
      actorId,
      action: 'theme.delete',
      entityType: 'theme',
      entityId: id,
      data: { slug: theme.slug },
    });
  }

  private async findOrThrow(id: string) {
    const theme = await this.prisma.theme.findUnique({ where: { id } });
    if (!theme) throw new NotFoundException('Thème introuvable.');
    return theme;
  }
}
