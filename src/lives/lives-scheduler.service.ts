import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env, NodeEnv } from '../config/env.validation';
import { LivePlatform, LiveStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { liveSelect } from './live-presenter';
import { LivesService } from './lives.service';

const TICK_MS = 60_000;
/** Une même vidéo YouTube n'est vérifiée qu'une fois toutes les 2 minutes. */
const YOUTUBE_RECHECK_MS = 2 * 60_000;
/** Programmés vérifiés seulement s'ils commencent dans moins de 24 h (économie du quota). */
const YOUTUBE_LOOKAHEAD_MS = 24 * 60 * 60_000;

interface YoutubeVideo {
  id: string;
  snippet?: { liveBroadcastContent?: 'live' | 'upcoming' | 'none' };
  liveStreamingDetails?: {
    actualStartTime?: string;
    actualEndTime?: string;
    scheduledStartTime?: string;
  };
}

/**
 * Tâche planifiée légère (toutes les minutes) : passages automatiques des lives
 * et, si YOUTUBE_API_KEY est définie, vérification de l'état réel des lives YouTube
 * (videos.list, 1 unité de quota par appel de 50 vidéos au plus).
 */
@Injectable()
export class LivesSchedulerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(LivesSchedulerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly lives: LivesService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap() {
    // Pas de tâche de fond pendant les tests (appel direct de tick)
    if (this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Test) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      await this.syncYoutube(now);
      await this.lives.refreshStatuses(now);
    } catch (error) {
      this.logger.warn(`Mise à jour des lives reportée : ${String(error)}`);
    } finally {
      this.running = false;
    }
  }

  /** Ignorée silencieusement sans clé API. Renvoie le nombre de lives modifiés. */
  async syncYoutube(
    now = new Date(),
    options: {
      key?: string;
      fetchVideos?: (ids: string[], key: string) => Promise<YoutubeVideo[]>;
    } = {},
  ): Promise<number> {
    const key =
      options.key ?? this.config.get('YOUTUBE_API_KEY', { infer: true });
    const fetchVideos =
      options.fetchVideos ?? ((ids, k) => this.fetchVideos(ids, k));
    if (!key) return 0;
    const rows = await this.prisma.liveStream.findMany({
      where: {
        platform: LivePlatform.YOUTUBE,
        videoId: { not: null },
        hiddenByAdmin: false,
        OR: [
          { youtubeCheckedAt: null },
          {
            youtubeCheckedAt: {
              lt: new Date(now.getTime() - YOUTUBE_RECHECK_MS),
            },
          },
        ],
        AND: [
          {
            OR: [
              { status: LiveStatus.LIVE },
              {
                status: LiveStatus.SCHEDULED,
                scheduledAt: {
                  lte: new Date(now.getTime() + YOUTUBE_LOOKAHEAD_MS),
                },
              },
            ],
          },
        ],
      },
      select: liveSelect,
      orderBy: { youtubeCheckedAt: { sort: 'asc', nulls: 'first' } },
      take: 50,
    });
    if (rows.length === 0) return 0;

    let videos: YoutubeVideo[];
    try {
      videos = await fetchVideos(
        [...new Set(rows.map((r) => r.videoId as string))],
        key,
      );
    } catch (error) {
      this.logger.warn(`Vérification YouTube indisponible : ${String(error)}`);
      return 0;
    }
    await this.prisma.liveStream.updateMany({
      where: { id: { in: rows.map((r) => r.id) } },
      data: { youtubeCheckedAt: now },
    });
    const byId = new Map(videos.map((v) => [v.id, v]));
    let changed = 0;
    for (const row of rows) {
      const details = byId.get(row.videoId as string)?.liveStreamingDetails;
      if (!details) continue;
      if (details.actualEndTime) {
        if (
          await this.lives.transition(row, {
            status: LiveStatus.ENDED,
            endedAt: new Date(details.actualEndTime),
          })
        )
          changed++;
      } else if (
        details.actualStartTime &&
        row.status === LiveStatus.SCHEDULED
      ) {
        if (
          await this.lives.transition(row, {
            status: LiveStatus.LIVE,
            startedAt: new Date(details.actualStartTime),
          })
        )
          changed++;
      } else if (
        details.scheduledStartTime &&
        row.status === LiveStatus.SCHEDULED &&
        row.scheduledAt?.getTime() !==
          new Date(details.scheduledStartTime).getTime()
      ) {
        if (
          await this.lives.transition(row, {
            status: LiveStatus.SCHEDULED,
            scheduledAt: new Date(details.scheduledStartTime),
          })
        )
          changed++;
      }
    }
    return changed;
  }

  private async fetchVideos(
    ids: string[],
    key: string,
  ): Promise<YoutubeVideo[]> {
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part', 'liveStreamingDetails,snippet');
    url.searchParams.set('id', ids.join(','));
    url.searchParams.set('key', key);
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`YouTube a répondu ${res.status}`);
    const body = (await res.json()) as { items?: YoutubeVideo[] };
    return body.items ?? [];
  }
}
