import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccessService } from '../access/access.service';
import { AuditService } from '../common/audit/audit.service';
import type { ContentLanguage } from '../common/i18n/language';
import { Env, NodeEnv } from '../config/env.validation';
import {
  ImportItemStatus,
  ImportSourceKind,
  MediaKind,
  Prisma,
} from '../generated/prisma/client';
import { MEDIA_RULES } from '../media/media-rules';
import { MediaService, PUBLISHER_ROLES } from '../media/media.service';
import { PrismaService } from '../prisma/prisma.service';
import { TeachingsService } from '../teachings/teachings.service';
import { CreateLinksImportDto, UpdateImportSourceDto } from './dto/imports.dto';
import { FeedEpisode, parseFeed } from './feed';
import {
  FetchOptions,
  ImportError,
  download,
  fetchText,
  kindOfMime,
} from './remote-fetch';
import {
  isYoutubeHost,
  youtubeVideoIdOf,
  youtubeWatchUrl,
} from '../teachings/youtube';

const TICK_MS = 15_000;
/** Tentatives d'un épisode avant abandon (erreurs passagères : réseau, site saturé) */
const MAX_ATTEMPTS = 3;
/** Épisodes au plus par flux (au-delà : les plus récents) */
const MAX_EPISODES = 1000;
/** Lignes au plus par liste de liens */
export const MAX_LINKS = 500;
/** Un import resté « en cours » plus longtemps (redémarrage du serveur) est remis en file */
const STALE_IMPORTING_MS = 2 * 60 * 60_000;

/** Code à placer dans la description du podcast : prouve que la branche en est propriétaire. */
export function verificationCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += alphabet[randomInt(alphabet.length)];
  return `ECLESIFY-${code}`;
}

type SourceRow = Prisma.ImportSourceGetPayload<object>;

@Injectable()
export class ImportsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger('Import');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly media: MediaService,
    private readonly teachings: TeachingsService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // ── Tâche de fond ──

  async onApplicationBootstrap() {
    // Pas de tâche de fond pendant les tests (appels directs de runPending / syncDue)
    if (this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Test) return;
    if (!this.config.get('IMPORTS_ENABLED', { infer: true })) return;
    // Imports interrompus par un redémarrage : remis en file
    await this.prisma.importItem.updateMany({
      where: { status: ImportItemStatus.IMPORTING },
      data: { status: ImportItemStatus.PENDING },
    });
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.syncDue();
      await this.runPending(1);
    } catch (error) {
      this.logger.warn(`Import : cycle reporté (${String(error)}).`);
    } finally {
      this.running = false;
    }
  }

  private fetchOptions(timeoutMs = 20_000): FetchOptions {
    return {
      allowPrivate: this.config.get('IMPORT_ALLOW_PRIVATE_HOSTS', {
        infer: true,
      }),
      timeoutMs,
    };
  }

  // ── Sources : podcast (RSS) ──

  /**
   * Ajoute un podcast : lit le flux, renvoie l'aperçu et le code à placer dans sa description.
   * Rien n'est importé avant la vérification (verify). Le même flux, déjà ajouté, est renvoyé tel quel.
   */
  async addFeed(
    userId: string,
    branchId: string,
    rawUrl: string,
    language?: ContentLanguage,
  ) {
    const branch = await this.assertBranch(userId, branchId);
    const url = rawUrl.trim();
    const feed = await this.readFeed(url);
    const existing = await this.prisma.importSource.findUnique({
      where: { branchId_url: { branchId, url } },
    });
    const source =
      existing ??
      (await this.prisma.importSource.create({
        data: {
          organizationId: branch.organizationId,
          branchId,
          createdById: userId,
          kind: ImportSourceKind.RSS,
          url,
          title: feed.title,
          imageUrl: feed.imageUrl,
          verificationCode: verificationCode(),
          language: language ?? 'fr',
        },
      }));
    const withMedia = feed.episodes.filter((e) => e.mediaUrl).length;
    return {
      ...(await this.present(source)),
      preview: {
        title: feed.title,
        imageUrl: feed.imageUrl,
        episodeCount: feed.episodes.length,
        importableCount: withMedia,
        episodes: feed.episodes.slice(0, 5).map((e) => ({
          title: e.title,
          preachedOn: e.preachedOn,
          hasMedia: !!e.mediaUrl,
        })),
      },
    };
  }

  /**
   * Vérifie la propriété du podcast : le code doit figurer dans le flux (description du podcast
   * ou d'un épisode, que seul son propriétaire peut modifier). Met ensuite tous les épisodes en file.
   */
  async verify(userId: string, sourceId: string) {
    const source = await this.loadSource(userId, sourceId);
    if (source.kind !== ImportSourceKind.RSS || !source.url) {
      throw new BadRequestException('Seul un podcast se vérifie.');
    }
    if (!source.verifiedAt) {
      const xml = await this.fetchFeedXml(source.url);
      if (!xml.includes(source.verificationCode)) {
        throw new BadRequestException(
          `Code ${source.verificationCode} introuvable dans le podcast. Ajoutez-le à sa description chez votre hébergeur, enregistrez, puis réessayez (la mise à jour du flux peut prendre quelques minutes).`,
        );
      }
      await this.prisma.importSource.update({
        where: { id: source.id },
        data: { verifiedAt: new Date() },
      });
      await this.audit.log({
        actorId: userId,
        action: 'import.verify',
        entityType: 'import_source',
        entityId: source.id,
        data: { url: source.url },
      });
      await this.enqueueFeed(source.id, this.parseOrReject(xml));
    }
    return this.get(userId, source.id);
  }

  // ── Sources : liste de liens ──

  /** Liste de liens (collée depuis Excel ou un CSV) : droits attestés par le pasteur, import immédiat. */
  async addLinks(userId: string, branchId: string, dto: CreateLinksImportDto) {
    if (!dto.attest) {
      throw new BadRequestException(
        'Confirmez que votre ministère détient les droits sur ces enseignements.',
      );
    }
    const branch = await this.assertBranch(userId, branchId);
    // Liens en double : le premier compte
    const seen = new Set<string>();
    const rows = dto.items.filter((r) => {
      const key = r.url.trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const source = await this.prisma.importSource.create({
      data: {
        organizationId: branch.organizationId,
        branchId,
        createdById: userId,
        kind: ImportSourceKind.LINKS,
        title: dto.title?.trim() || 'Liste de liens',
        verificationCode: verificationCode(),
        verifiedAt: new Date(),
        autoSync: false,
        language: dto.language ?? 'fr',
        items: {
          create: rows.map((r) => ({
            externalId: r.url.trim().slice(0, 1000),
            title: (r.title ?? '').trim().slice(0, 200),
            description: r.description?.trim().slice(0, 5000) || null,
            preachedOn: r.preachedOn
              ? new Date(`${r.preachedOn.slice(0, 10)}T00:00:00.000Z`)
              : null,
            mediaUrl: r.url.trim().slice(0, 2000),
          })),
        },
      },
    });
    await this.audit.log({
      actorId: userId,
      action: 'import.links',
      entityType: 'import_source',
      entityId: source.id,
      data: { count: rows.length, attested: true },
    });
    return this.get(userId, source.id);
  }

  // ── Lecture et gestion ──

  async list(userId: string, branchId: string) {
    await this.assertBranch(userId, branchId);
    const sources = await this.prisma.importSource.findMany({
      where: { branchId },
      orderBy: { createdAt: 'desc' },
    });
    return Promise.all(sources.map((s) => this.present(s)));
  }

  async get(userId: string, sourceId: string) {
    const source = await this.loadSource(userId, sourceId);
    const items = await this.prisma.importItem.findMany({
      where: { sourceId },
      orderBy: [
        { preachedOn: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'asc' },
      ],
      take: 1000,
    });
    return {
      ...(await this.present(source)),
      items: items.map((i) => ({
        id: i.id,
        title: i.title,
        preachedOn: i.preachedOn?.toISOString().slice(0, 10) ?? null,
        status: i.status,
        error: i.error,
        teachingId: i.teachingId,
        mediaUrl: i.mediaUrl,
      })),
    };
  }

  async update(userId: string, sourceId: string, dto: UpdateImportSourceDto) {
    await this.loadSource(userId, sourceId);
    await this.prisma.importSource.update({
      where: { id: sourceId },
      data: {
        autoSync: dto.autoSync,
        isActive: dto.isActive,
        language: dto.language,
      },
    });
    return this.get(userId, sourceId);
  }

  /** Remet en file les épisodes en échec. */
  async retry(userId: string, sourceId: string) {
    await this.loadSource(userId, sourceId);
    await this.prisma.importItem.updateMany({
      where: { sourceId, status: ImportItemStatus.FAILED },
      data: { status: ImportItemStatus.PENDING, attempts: 0, error: null },
    });
    return this.get(userId, sourceId);
  }

  /** Supprime la source et sa file ; les brouillons déjà créés restent. */
  async remove(userId: string, sourceId: string) {
    await this.loadSource(userId, sourceId);
    await this.prisma.importSource.delete({ where: { id: sourceId } });
    await this.audit.log({
      actorId: userId,
      action: 'import.delete',
      entityType: 'import_source',
      entityId: sourceId,
    });
    return { deleted: true };
  }

  // ── Synchronisation des podcasts ──

  /** Podcasts vérifiés à relire (nouveaux épisodes) : tous les IMPORT_SYNC_HOURS. */
  async syncDue(now = new Date()): Promise<number> {
    const hours = this.config.get('IMPORT_SYNC_HOURS', { infer: true });
    const due = await this.prisma.importSource.findMany({
      where: {
        kind: ImportSourceKind.RSS,
        isActive: true,
        autoSync: true,
        verifiedAt: { not: null },
        OR: [
          { lastSyncAt: null },
          { lastSyncAt: { lt: new Date(now.getTime() - hours * 3_600_000) } },
        ],
      },
      take: 10,
    });
    let added = 0;
    for (const source of due) added += await this.sync(source);
    return added;
  }

  /** Relit un podcast et met ses nouveaux épisodes en file ; renvoie leur nombre. */
  async sync(source: SourceRow): Promise<number> {
    try {
      const feed = parseFeed(await this.fetchFeedXml(source.url!));
      return await this.enqueueFeed(source.id, feed);
    } catch (error) {
      const message =
        error instanceof ImportError
          ? error.message
          : 'Lecture du podcast impossible.';
      await this.prisma.importSource.update({
        where: { id: source.id },
        data: { lastSyncAt: new Date(), lastError: message.slice(0, 500) },
      });
      return 0;
    }
  }

  private async enqueueFeed(
    sourceId: string,
    feed: { title: string; imageUrl: string | null; episodes: FeedEpisode[] },
  ): Promise<number> {
    const episodes = feed.episodes.slice(0, MAX_EPISODES);
    const result = await this.prisma.importItem.createMany({
      data: episodes.map((e) => ({
        sourceId,
        externalId: e.externalId,
        title: e.title,
        description: e.description,
        preachedOn: e.preachedOn
          ? new Date(`${e.preachedOn}T00:00:00.000Z`)
          : null,
        mediaUrl: e.mediaUrl?.slice(0, 2000) ?? null,
        coverUrl: e.coverUrl?.slice(0, 2000) ?? null,
        status: e.mediaUrl
          ? ImportItemStatus.PENDING
          : ImportItemStatus.SKIPPED,
        error: e.mediaUrl ? null : 'Épisode sans fichier audio ou vidéo.',
      })),
      skipDuplicates: true,
    });
    await this.prisma.importSource.update({
      where: { id: sourceId },
      data: {
        title: feed.title,
        imageUrl: feed.imageUrl,
        lastSyncAt: new Date(),
        lastError: null,
      },
    });
    if (result.count) {
      this.logger.log(`Import : ${result.count} épisode(s) mis en file.`);
    }
    return result.count;
  }

  // ── File d'import ──

  /** Importe jusqu'à [max] épisodes en file (les plus anciens d'abord) ; renvoie le nombre traité. */
  async runPending(max = 1): Promise<number> {
    let done = 0;
    while (done < max) {
      const next = await this.prisma.importItem.findFirst({
        where: {
          status: ImportItemStatus.PENDING,
          source: { isActive: true, verifiedAt: { not: null } },
        },
        orderBy: { createdAt: 'asc' },
        include: { source: true },
      });
      if (!next) break;
      // Réservation : une seule instance traite un épisode donné
      const claimed = await this.prisma.importItem.updateMany({
        where: { id: next.id, status: ImportItemStatus.PENDING },
        data: {
          status: ImportItemStatus.IMPORTING,
          attempts: { increment: 1 },
        },
      });
      if (!claimed.count) continue;
      await this.importOne(next, next.source, next.attempts + 1);
      done++;
    }
    // Imports bloqués (processus tué) : remis en file
    await this.prisma.importItem.updateMany({
      where: {
        status: ImportItemStatus.IMPORTING,
        updatedAt: { lt: new Date(Date.now() - STALE_IMPORTING_MS) },
      },
      data: { status: ImportItemStatus.PENDING },
    });
    return done;
  }

  /** Titre public d'une vidéo YouTube (oEmbed officiel), sinon un titre neutre à modifier. */
  private async youtubeTitle(videoId: string): Promise<string> {
    try {
      const json = await fetchText(
        `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(youtubeWatchUrl(videoId))}`,
        this.fetchOptions(),
        200_000,
      );
      const title = (JSON.parse(json) as { title?: unknown }).title;
      if (typeof title === 'string' && title.trim().length >= 2) {
        return title.trim().slice(0, 200);
      }
    } catch {
      // Vidéo privée ou YouTube injoignable : titre neutre, modifiable dans le brouillon
    }
    return 'Vidéo YouTube';
  }

  /** Titre, description, langue et date du brouillon créé pour un message importé. */
  private draftFields(
    item: {
      title: string;
      description: string | null;
      preachedOn: Date | null;
    },
    source: SourceRow,
  ) {
    return {
      title: item.title.length >= 2 ? item.title : `${item.title} —`,
      description: item.description ?? undefined,
      language: source.language as ContentLanguage,
      preachedOn: item.preachedOn?.toISOString().slice(0, 10),
    };
  }

  private async markDone(itemId: string, teachingId: string) {
    await this.prisma.importItem.update({
      where: { id: itemId },
      data: { status: ImportItemStatus.DONE, teachingId, error: null },
    });
  }

  private async importOne(
    item: {
      id: string;
      title: string;
      description: string | null;
      preachedOn: Date | null;
      mediaUrl: string | null;
      coverUrl: string | null;
    },
    source: SourceRow,
    attempt: number,
  ) {
    const dir = await mkdtemp(join(tmpdir(), 'eclesify-import-'));
    try {
      if (!item.mediaUrl) {
        throw new ImportError('Épisode sans fichier audio ou vidéo.');
      }
      // Vidéo YouTube : rien n'est téléchargé, le message se lit avec le lecteur YouTube intégré
      const youtubeVideoId = youtubeVideoIdOf(item.mediaUrl);
      if (youtubeVideoId) {
        if (!item.title) {
          item = { ...item, title: await this.youtubeTitle(youtubeVideoId) };
        }
        const coverId = item.coverUrl
          ? await this.importCover(item.coverUrl, source, dir)
          : null;
        const teaching = await this.teachings.create(
          source.createdById,
          source.branchId,
          {
            ...this.draftFields(item, source),
            youtubeUrl: youtubeWatchUrl(youtubeVideoId),
            coverId: coverId ?? undefined,
          },
        );
        await this.markDone(item.id, teaching.id);
        return;
      }
      if (isYoutubeHost(item.mediaUrl)) {
        throw new ImportError(
          'Ce lien YouTube ne désigne pas une vidéo : collez le lien d’une vidéo précise (youtube.com/watch?v=… ou youtu.be/…), pas celui d’une chaîne ou d’une playlist.',
        );
      }
      const timeoutMs =
        this.config.get('IMPORT_DOWNLOAD_TIMEOUT_MIN', { infer: true }) *
        60_000;
      const file = await download(
        item.mediaUrl,
        join(dir, 'media'),
        this.fetchOptions(timeoutMs),
        (mime) =>
          kindOfMime(mime) === MediaKind.AUDIO
            ? MEDIA_RULES.AUDIO.maxBytes
            : MEDIA_RULES.VIDEO.maxBytes,
      );
      const kind = kindOfMime(file.mimetype);
      if (kind !== MediaKind.AUDIO && kind !== MediaKind.VIDEO) {
        throw new ImportError(
          'Ce fichier n’est ni un audio ni une vidéo (formats acceptés : MP3, M4A, WAV, OGG, MP4, MOV…).',
        );
      }
      const multer = this.asMulter(file);
      await this.media.validateFile(kind, multer);
      const media = await this.media.store(
        source.organizationId,
        source.createdById,
        kind,
        multer,
      );
      const coverId = await this.importCover(
        item.coverUrl ?? source.imageUrl,
        source,
        dir,
      );
      const teaching = await this.teachings.create(
        source.createdById,
        source.branchId,
        {
          ...this.draftFields(item, source),
          mediaId: media.id,
          coverId: coverId ?? undefined,
        },
      );
      await this.markDone(item.id, teaching.id);
    } catch (error) {
      const retryable =
        error instanceof ImportError
          ? error.retryable
          : !(error instanceof HttpException);
      const message =
        error instanceof ImportError || error instanceof HttpException
          ? error.message
          : 'Import impossible pour le moment.';
      if (
        !(error instanceof ImportError) &&
        !(error instanceof HttpException)
      ) {
        this.logger.warn(`Import ${item.id} : ${String(error)}`);
      }
      await this.prisma.importItem.update({
        where: { id: item.id },
        data: {
          status:
            retryable && attempt < MAX_ATTEMPTS
              ? ImportItemStatus.PENDING
              : ImportItemStatus.FAILED,
          error: message.slice(0, 500),
        },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Pochette de l'épisode (ou du podcast) : facultative, un échec n'empêche pas l'import. */
  private async importCover(
    url: string | null,
    source: SourceRow,
    dir: string,
  ): Promise<string | null> {
    if (!url) return null;
    try {
      const file = await download(
        url,
        join(dir, 'cover'),
        this.fetchOptions(30_000),
        () => MEDIA_RULES.IMAGE.maxBytes,
      );
      if (kindOfMime(file.mimetype) !== MediaKind.IMAGE) return null;
      const multer = this.asMulter(file);
      await this.media.validateFile(MediaKind.IMAGE, multer);
      const cover = await this.media.store(
        source.organizationId,
        source.createdById,
        MediaKind.IMAGE,
        multer,
      );
      return cover.id;
    } catch {
      return null;
    }
  }

  private asMulter(file: {
    path: string;
    size: number;
    mimetype: string | null;
    originalname: string;
  }): Express.Multer.File {
    return {
      fieldname: 'file',
      originalname: file.originalname,
      encoding: '7bit',
      mimetype: file.mimetype ?? 'application/octet-stream',
      size: file.size,
      path: file.path,
      destination: '',
      filename: '',
    } as Express.Multer.File;
  }

  // ── Outils ──

  private async readFeed(url: string) {
    return this.parseOrReject(await this.fetchFeedXml(url));
  }

  /** Flux lu : erreur de lecture → 400 lisible (jamais 500). */
  private parseOrReject(xml: string) {
    try {
      return parseFeed(xml);
    } catch (error) {
      if (error instanceof ImportError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  private async fetchFeedXml(url: string): Promise<string> {
    try {
      return await fetchText(url, this.fetchOptions());
    } catch (error) {
      if (error instanceof ImportError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  private async assertBranch(userId: string, branchId: string) {
    await this.access.assertBranchRole(userId, branchId, PUBLISHER_ROLES);
    return this.prisma.branch.findUniqueOrThrow({
      where: { id: branchId },
      select: { id: true, organizationId: true },
    });
  }

  private async loadSource(userId: string, sourceId: string) {
    const source = await this.prisma.importSource.findUnique({
      where: { id: sourceId },
    });
    if (!source) throw new NotFoundException('Import introuvable.');
    await this.access.assertBranchRole(
      userId,
      source.branchId,
      PUBLISHER_ROLES,
    );
    return source;
  }

  private async present(source: SourceRow) {
    const grouped = await this.prisma.importItem.groupBy({
      by: ['status'],
      where: { sourceId: source.id },
      _count: { _all: true },
    });
    const count = (s: ImportItemStatus) =>
      grouped.find((g) => g.status === s)?._count._all ?? 0;
    return {
      id: source.id,
      kind: source.kind,
      url: source.url,
      title: source.title,
      imageUrl: source.imageUrl,
      verified: !!source.verifiedAt,
      // Le code ne sert qu'avant la vérification
      verificationCode: source.verifiedAt ? null : source.verificationCode,
      autoSync: source.autoSync,
      isActive: source.isActive,
      language: source.language,
      lastSyncAt: source.lastSyncAt,
      lastError: source.lastError,
      createdAt: source.createdAt,
      counts: {
        pending:
          count(ImportItemStatus.PENDING) + count(ImportItemStatus.IMPORTING),
        done: count(ImportItemStatus.DONE),
        failed: count(ImportItemStatus.FAILED),
        skipped: count(ImportItemStatus.SKIPPED),
      },
    };
  }
}
