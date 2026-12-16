import { Module } from '@nestjs/common';
import { HlsController } from './hls.controller';
import { HlsPlaylistService } from './hls-playlist.service';

/** Lecture HLS : playlists servies par l'API, segments signés ; contrat de lecture des enseignements. */
@Module({
  controllers: [HlsController],
  providers: [HlsPlaylistService],
  exports: [HlsPlaylistService],
})
export class HlsModule {}
