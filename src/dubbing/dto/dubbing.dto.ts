import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { MAX_OFFSET_MS } from '../dubbing-rules';

export class PutDubDto {
  /** Fichier audio déjà envoyé par le flux d'upload des médias (purpose=DUBBING) */
  @IsUUID()
  mediaId!: string;

  /** Calage de la voix en millisecondes : > 0 retarde la voix, < 0 l'avance (−30000 à 30000) */
  @IsOptional()
  @IsInt()
  @Min(-MAX_OFFSET_MS)
  @Max(MAX_OFFSET_MS)
  offsetMs?: number;
}

export class PatchDubDto {
  /** Nouveau calage de la voix en millisecondes (−30000 à 30000) */
  @IsInt()
  @Min(-MAX_OFFSET_MS)
  @Max(MAX_OFFSET_MS)
  offsetMs!: number;
}
