import { IsIn } from 'class-validator';
import { MediaKind } from '../../generated/prisma/client';

export class UploadMediaDto {
  /** Nature du fichier (la vidéo arrivera plus tard) */
  @IsIn([MediaKind.AUDIO, MediaKind.IMAGE, MediaKind.DOCUMENT])
  kind!: MediaKind;
}
