import { Module } from '@nestjs/common';
import { PushModule } from '../push/push.module';
import { ServantChurchService } from './servant-church.service';

/**
 * Règle « un serviteur n'a pas d'église », partagée avec les églises (inscription d'un ministère,
 * ajout d'un membre, statut d'une église) sans dépendre du reste du module des serviteurs.
 */
@Module({
  imports: [PushModule],
  providers: [ServantChurchService],
  exports: [ServantChurchService],
})
export class ServantChurchModule {}
