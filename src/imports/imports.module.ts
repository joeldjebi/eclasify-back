import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { TeachingsModule } from '../teachings/teachings.module';
import { ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';

/** Import d'enseignements existants : podcast (RSS) et liste de liens. */
@Module({
  imports: [MediaModule, TeachingsModule],
  controllers: [ImportsController],
  providers: [ImportsService],
  exports: [ImportsService],
})
export class ImportsModule {}
