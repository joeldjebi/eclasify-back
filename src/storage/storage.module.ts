import { Global, Module } from '@nestjs/common';
import { FilesController } from './files.controller';
import { ImagesController } from './images.controller';
import { MediaSegmentsController } from './media-segments.controller';
import { StorageService } from './storage.service';

@Global()
@Module({
  controllers: [FilesController, ImagesController, MediaSegmentsController],
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageModule {}
