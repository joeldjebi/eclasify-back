import { Module } from '@nestjs/common';
import { CoverImageService } from './cover-image.service';
import { MediaLibraryService } from './media-library.service';
import { MediaProcessorService } from './media-processor.service';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

@Module({
  controllers: [MediaController],
  providers: [
    MediaService,
    MediaProcessorService,
    CoverImageService,
    MediaLibraryService,
  ],
  exports: [MediaService, MediaProcessorService, CoverImageService],
})
export class MediaModule {}
