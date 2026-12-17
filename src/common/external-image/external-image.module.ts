import { Global, Module } from '@nestjs/common';
import { ExternalImageService } from './external-image.service';

@Global()
@Module({
  providers: [ExternalImageService],
  exports: [ExternalImageService],
})
export class ExternalImageModule {}
