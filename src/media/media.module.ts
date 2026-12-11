import { Module } from '@nestjs/common';
import { MediaProcessorService } from './media-processor.service';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

@Module({
  controllers: [MediaController],
  providers: [MediaService, MediaProcessorService],
  exports: [MediaService, MediaProcessorService],
})
export class MediaModule {}
