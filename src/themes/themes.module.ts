import { Module } from '@nestjs/common';
import {
  AdminThemesController,
  CatalogThemesController,
} from './themes.controller';
import { ThemesService } from './themes.service';

/** Thèmes de besoin (Foi, Prière, Famille & couple…). */
@Module({
  controllers: [CatalogThemesController, AdminThemesController],
  providers: [ThemesService],
})
export class ThemesModule {}
