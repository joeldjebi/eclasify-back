import { IsIn } from 'class-validator';
import { MediaKind } from '../../generated/prisma/client';

export class UploadMediaDto {
  /** Nature du fichier */
  @IsIn([MediaKind.AUDIO, MediaKind.VIDEO, MediaKind.IMAGE, MediaKind.DOCUMENT])
  kind!: MediaKind;
}
