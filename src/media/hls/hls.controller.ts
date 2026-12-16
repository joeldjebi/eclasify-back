import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { HlsPlaylistService } from './hls-playlist.service';

/**
 * Playlists HLS (voir docs/playback-hls.md). Pas d'en-tête Authorization : le jeton est dans
 * l'URL, ce qui permet à AVPlayer, ExoPlayer et hls.js de charger master, variantes et segments
 * avec leur réseau natif. Les segments, eux, viennent directement du stockage (URL signées).
 */
@ApiExcludeController()
@Public()
@Controller('hls')
export class HlsController {
  constructor(private readonly hls: HlsPlaylistService) {}

  @Get(':token/:set/:file')
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  async serve(
    @Param('token') token: string,
    @Param('set') set: string,
    @Param('file') file: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const body = await this.hls.playlist(token, set, file);
    const gzip =
      body.gzip !== null &&
      /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    res.set({
      'Content-Type': 'application/vnd.apple.mpegurl',
      // Lien lié au média et stable à l'heure près : le lecteur peut le garder quelques minutes
      'Cache-Control': 'private, max-age=600',
      Vary: 'Accept-Encoding',
      ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    });
    res.send(gzip ? body.gzip : body.text);
  }
}
