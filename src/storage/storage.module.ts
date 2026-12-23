import { Global, Module } from '@nestjs/common';
import { FilesController } from './files.controller';
import { ImagesController } from './images.controller';
import { StorageService } from './storage.service';

@Global()
@Module({
  controllers: [FilesController, ImagesController],
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageModule {}
