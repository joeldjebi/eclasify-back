import { IsIn, IsOptional } from 'class-validator';
import { MediaKind } from '../../generated/prisma/client';

export class UploadMediaDto {
  /** Nature du fichier */
  @IsIn([MediaKind.AUDIO, MediaKind.VIDEO, MediaKind.IMAGE, MediaKind.DOCUMENT])
  kind!: MediaKind;

  /**
   * Usage particulier : `DUBBING` = enregistrement de doublage (audio seulement), rattaché ensuite
   * par PUT /teachings/:id/dubs/:lang ; hors médiathèque, sans HLS.
   */
  @IsOptional()
  @IsIn(['DUBBING'])
  purpose?: 'DUBBING';
}
