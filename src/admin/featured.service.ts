import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { extname } from 'node:path';
import { AuditService } from '../common/audit/audit.service';
import { slugify } from '../common/utils/slugify';
import { MediaKind, MediaStatus, Prisma } from '../generated/prisma/client';
import { CoverImageService } from '../media/cover-image.service';
import { matchesMagicBytes, MEDIA_RULES } from '../media/media-rules';
import { readHead } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { CatalogService } from '../teachings/catalog.service';
import { coverImageSelect, resolveCover } from '../teachings/cover';
import { rotateBySeed } from '../common/utils/seeded-order';
import { AdminTeachingsService } from './admin-teachings.service';
import {
  CreateCollectionDto,
  SetFeaturedDto,
  UpdateCollectionDto,
} from './dto/admin.dto';

const collectionSelect = {
  id: true,
  title: true,
  slug: true,
  description: true,
  position: true,
  isActive: true,
  activeFrom: true,
  activeTo: true,
  createdAt: true,
  updatedAt: true,
  cover: { select: coverImageSelect },
  items: {
    select: { teachingId: true },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  },
} satisfies Prisma.FeaturedCollectionSelect;

type CollectionRow = Prisma.FeaturedCollectionGetPayload<{
  select: typeof collectionSelect;
}>;

/** Sélection affichée maintenant : active et dans sa période. */
const activeCollection = (now: Date): Prisma.FeaturedCollectionWhereInput => ({
  isActive: true,
  AND: [
    { OR: [{ activeFrom: null }, { activeFrom: { lte: now } }] },
    { OR: [{ activeTo: null }, { activeTo: { gte: now } }] },
  ],
});

/**
 * Mise en avant éditoriale : « À la une » de l'accueil de l'app et sélections thématiques.
 * Seuls les enseignements visibles (même règle que le catalogue) sont servis à l'app.
 */
@Injectable()
export class FeaturedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly catalog: CatalogService,
    private readonly teachings: AdminTeachingsService,
    private readonly covers: CoverImageService,
  ) {}

  // ── App (public) ───────────────────────────

  /**
   * Accueil de l'app : `hero` = premier enseignement « À la une » encore visible
   * (null si aucun choix : l'app garde son choix automatique) et sélections en cours,
   * avec leurs enseignements visibles, dans l'ordre choisi.
   */
  async publicFeatured(viewerId?: string, seed?: string) {
    const now = new Date();
    const [heroRows, collections] = await Promise.all([
      this.prisma.featuredTeaching.findMany({
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        select: { teachingId: true },
      }),
      this.prisma.featuredCollection.findMany({
        where: activeCollection(now),
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        select: collectionSelect,
      }),
    ]);
    const ids = [
      ...new Set([
        ...heroRows.map((h) => h.teachingId),
        ...collections.flatMap((c) => c.items.map((i) => i.teachingId)),
      ]),
    ];
    const visible = await this.catalog.presentVisibleByIds(ids, viewerId);
    const ordered = heroRows.flatMap((h) => {
      const t = visible.get(h.teachingId);
      return t ? [t] : [];
    });
    // Ordre voulu par le Super Admin conservé ; avec une graine, seul le premier montré
    // tourne (décalage circulaire), pour que « À la une » ne soit pas toujours le même.
    const heroes = seed ? rotateBySeed(ordered, seed) : ordered;
    const presented = await Promise.all(
      collections.map(async (c) => ({
        id: c.id,
        title: c.title,
        slug: c.slug,
        description: c.description,
        ...(await resolveCover(this.storage, { series: c.cover })),
        items: c.items.flatMap((i) => {
          const t = visible.get(i.teachingId);
          return t ? [t] : [];
        }),
      })),
    );
    return {
      hero: heroes[0] ?? null,
      heroes,
      collections: presented.filter((c) => c.items.length > 0),
    };
  }

  // ── Console ─────────────────────────────────

  private async presentCollection(c: CollectionRow, now = new Date()) {
    const { cover, items, ...rest } = c;
    const teachings = await this.teachings.presentByIds(
      items.map((i) => i.teachingId),
    );
    const live =
      c.isActive &&
      (!c.activeFrom || c.activeFrom <= now) &&
      (!c.activeTo || c.activeTo >= now);
    return {
      ...rest,
      ...(await resolveCover(this.storage, { series: cover })),
      /** Affichée dans l'app en ce moment */
      isLive: live,
      items: teachings,
    };
  }

  async getAdmin() {
    const [heroRows, collections] = await Promise.all([
      this.prisma.featuredTeaching.findMany({
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        select: { teachingId: true },
      }),
      this.prisma.featuredCollection.findMany({
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        select: collectionSelect,
      }),
    ]);
    const now = new Date();
    return {
      heroes: await this.teachings.presentByIds(
        heroRows.map((h) => h.teachingId),
      ),
      collections: await Promise.all(
        collections.map((c) => this.presentCollection(c, now)),
      ),
    };
  }

  private async assertTeachingsExist(ids: string[]) {
    if (ids.length === 0) return;
    const found = await this.prisma.teaching.count({
      where: { id: { in: ids } },
    });
    if (found !== ids.length) {
      throw new BadRequestException('Un des enseignements est introuvable.');
    }
  }

  /** Remplace la liste « À la une » (ordre = priorité). */
  async setHero(adminId: string, dto: SetFeaturedDto) {
    await this.assertTeachingsExist(dto.teachingIds);
    await this.prisma.$transaction([
      this.prisma.featuredTeaching.deleteMany({}),
      this.prisma.featuredTeaching.createMany({
        data: dto.teachingIds.map((teachingId, position) => ({
          teachingId,
          position,
        })),
      }),
    ]);
    await this.audit.log({
      actorId: adminId,
      action: 'featured.hero_update',
      entityType: 'featured',
      data: { teachingIds: dto.teachingIds },
    });
    return this.getAdmin();
  }

  async findCollection(id: string) {
    const c = await this.prisma.featuredCollection.findUnique({
      where: { id },
      select: collectionSelect,
    });
    if (!c) throw new NotFoundException('Sélection introuvable.');
    return this.presentCollection(c);
  }

  private async uniqueSlug(base: string, exceptId?: string) {
    const root = base || 'selection';
    for (let i = 0; i < 50; i++) {
      const slug = i === 0 ? root : `${root.slice(0, 55)}-${i + 1}`;
      const existing = await this.prisma.featuredCollection.findUnique({
        where: { slug },
        select: { id: true },
      });
      if (!existing || existing.id === exceptId) return slug;
    }
    return `${root.slice(0, 50)}-${randomUUID().slice(0, 8)}`;
  }

  private checkDates(from?: string | null, to?: string | null) {
    if (from && to && new Date(from) > new Date(to)) {
      throw new BadRequestException(
        'La date de fin doit être après la date de début.',
      );
    }
  }

  async createCollection(adminId: string, dto: CreateCollectionDto) {
    this.checkDates(dto.activeFrom, dto.activeTo);
    const teachingIds = dto.teachingIds ?? [];
    await this.assertTeachingsExist(teachingIds);
    if (dto.slug) {
      const taken = await this.prisma.featuredCollection.findUnique({
        where: { slug: dto.slug },
      });
      if (taken) throw new ConflictException('Cette adresse est déjà prise.');
    }
    const slug = dto.slug ?? (await this.uniqueSlug(slugify(dto.title)));
    const last = await this.prisma.featuredCollection.aggregate({
      _max: { position: true },
    });
    const position = dto.position ?? (last._max.position ?? -1) + 1;
    const created = await this.prisma.featuredCollection.create({
      data: {
        title: dto.title,
        slug,
        description: dto.description ?? null,
        position,
        isActive: dto.isActive ?? true,
        activeFrom: dto.activeFrom ? new Date(dto.activeFrom) : null,
        activeTo: dto.activeTo ? new Date(dto.activeTo) : null,
        items: {
          create: teachingIds.map((teachingId, i) => ({
            teachingId,
            position: i,
          })),
        },
      },
      select: { id: true },
    });
    await this.audit.log({
      actorId: adminId,
      action: 'featured_collection.create',
      entityType: 'featured_collection',
      entityId: created.id,
      data: { title: dto.title, slug },
    });
    return this.findCollection(created.id);
  }

  async updateCollection(
    adminId: string,
    id: string,
    dto: UpdateCollectionDto,
  ) {
    const current = await this.prisma.featuredCollection.findUnique({
      where: { id },
    });
    if (!current) throw new NotFoundException('Sélection introuvable.');
    const from =
      dto.activeFrom !== undefined
        ? dto.activeFrom
        : current.activeFrom?.toISOString();
    const to =
      dto.activeTo !== undefined
        ? dto.activeTo
        : current.activeTo?.toISOString();
    this.checkDates(from, to);
    if (dto.slug && dto.slug !== current.slug) {
      const taken = await this.prisma.featuredCollection.findUnique({
        where: { slug: dto.slug },
      });
      if (taken) throw new ConflictException('Cette adresse est déjà prise.');
    }
    await this.prisma.featuredCollection.update({
      where: { id },
      data: {
        title: dto.title,
        slug: dto.slug,
        description: dto.description,
        position: dto.position,
        isActive: dto.isActive,
        activeFrom:
          dto.activeFrom === undefined
            ? undefined
            : dto.activeFrom
              ? new Date(dto.activeFrom)
              : null,
        activeTo:
          dto.activeTo === undefined
            ? undefined
            : dto.activeTo
              ? new Date(dto.activeTo)
              : null,
      },
    });
    await this.audit.log({
      actorId: adminId,
      action: 'featured_collection.update',
      entityType: 'featured_collection',
      entityId: id,
      data: { ...dto },
    });
    return this.findCollection(id);
  }

  async setCollectionItems(adminId: string, id: string, teachingIds: string[]) {
    await this.findCollectionRow(id);
    await this.assertTeachingsExist(teachingIds);
    await this.prisma.$transaction([
      this.prisma.featuredCollectionItem.deleteMany({
        where: { collectionId: id },
      }),
      this.prisma.featuredCollectionItem.createMany({
        data: teachingIds.map((teachingId, position) => ({
          collectionId: id,
          teachingId,
          position,
        })),
      }),
    ]);
    await this.audit.log({
      actorId: adminId,
      action: 'featured_collection.items',
      entityType: 'featured_collection',
      entityId: id,
      data: { teachingIds },
    });
    return this.findCollection(id);
  }

  /** Nouvel ordre des sélections (toutes, dans l'ordre voulu). */
  async reorderCollections(adminId: string, ids: string[]) {
    const count = await this.prisma.featuredCollection.count({
      where: { id: { in: ids } },
    });
    if (count !== ids.length) {
      throw new BadRequestException('Une des sélections est introuvable.');
    }
    await this.prisma.$transaction(
      ids.map((id, position) =>
        this.prisma.featuredCollection.update({
          where: { id },
          data: { position },
        }),
      ),
    );
    await this.audit.log({
      actorId: adminId,
      action: 'featured_collection.reorder',
      entityType: 'featured_collection',
      data: { ids },
    });
    return this.getAdmin();
  }

  private async findCollectionRow(id: string) {
    const c = await this.prisma.featuredCollection.findUnique({
      where: { id },
      select: { id: true, title: true, coverId: true },
    });
    if (!c) throw new NotFoundException('Sélection introuvable.');
    return c;
  }

  async deleteCollection(adminId: string, id: string) {
    const c = await this.findCollectionRow(id);
    await this.prisma.featuredCollection.delete({ where: { id } });
    if (c.coverId) await this.removeCoverFile(c.coverId);
    await this.audit.log({
      actorId: adminId,
      action: 'featured_collection.delete',
      entityType: 'featured_collection',
      entityId: id,
      data: { title: c.title },
    });
  }

  /** Image de couverture d'une sélection (JPEG, PNG ou WebP, 5 Mo max). */
  async setCover(
    adminId: string,
    id: string,
    file: Express.Multer.File | undefined,
  ) {
    if (!file) throw new BadRequestException('Fichier manquant.');
    try {
      const c = await this.findCollectionRow(id);
      const rules = MEDIA_RULES[MediaKind.IMAGE];
      if (!rules.mimeTypes.includes(file.mimetype)) {
        throw new BadRequestException(
          'Format non accepté : JPEG, PNG ou WebP.',
        );
      }
      if (file.size > rules.maxBytes) {
        throw new PayloadTooLargeException(
          `Image trop lourde : ${Math.round(rules.maxBytes / 1024 / 1024)} Mo maximum.`,
        );
      }
      if (!matchesMagicBytes(file.mimetype, await readHead(file.path))) {
        throw new BadRequestException(
          'Le contenu du fichier ne correspond pas à son type.',
        );
      }
      const mediaId = randomUUID();
      const ext = extname(file.originalname)
        .toLowerCase()
        .replace(/[^.a-z0-9]/g, '');
      const key = `platform/collections/${id}/${mediaId}/original${ext}`;
      await this.storage.put(key, file.path, file.mimetype);
      await this.prisma.mediaFile.create({
        data: {
          id: mediaId,
          kind: MediaKind.IMAGE,
          uploadedById: adminId,
          originalName: file.originalname.slice(0, 255),
          originalPath: key,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          status: MediaStatus.READY,
        },
      });
      try {
        await this.covers.ensureVariants(mediaId);
      } catch (error) {
        await this.removeCoverFile(mediaId);
        throw error;
      }
      await this.prisma.featuredCollection.update({
        where: { id },
        data: { coverId: mediaId },
      });
      if (c.coverId) await this.removeCoverFile(c.coverId);
      await this.audit.log({
        actorId: adminId,
        action: 'featured_collection.cover',
        entityType: 'featured_collection',
        entityId: id,
      });
      return this.findCollection(id);
    } finally {
      await rm(file.path, { force: true });
    }
  }

  async removeCover(adminId: string, id: string) {
    const c = await this.findCollectionRow(id);
    if (c.coverId) {
      await this.prisma.featuredCollection.update({
        where: { id },
        data: { coverId: null },
      });
      await this.removeCoverFile(c.coverId);
      await this.audit.log({
        actorId: adminId,
        action: 'featured_collection.cover_remove',
        entityType: 'featured_collection',
        entityId: id,
      });
    }
    return this.findCollection(id);
  }

  /** Supprime une image de couverture de sélection (fichiers et ligne). */
  private async removeCoverFile(mediaId: string) {
    const media = await this.prisma.mediaFile.findUnique({
      where: { id: mediaId },
      select: {
        originalPath: true,
        thumbnailPath: true,
        thumbnailSquarePath: true,
      },
    });
    if (!media) return;
    await this.prisma.mediaFile.delete({ where: { id: mediaId } });
    for (const path of [
      media.originalPath,
      media.thumbnailPath,
      media.thumbnailSquarePath,
    ]) {
      if (path) await this.storage.delete(path).catch(() => undefined);
    }
  }
}
