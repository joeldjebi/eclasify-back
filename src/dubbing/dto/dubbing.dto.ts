import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { AI_VOICES, AiVoice } from '../ai-voice-rules';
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

export class AutoDubDto {
  /** Voix de synthèse générique : male ou female */
  @IsIn(AI_VOICES)
  voice!: AiVoice;
}

export class PublishDubDto {
  /** Doublage automatique : l'église confirme l'avoir écouté (exigé si DUBBING_AI_AUTO_PUBLISH=false) */
  @IsOptional()
  @IsBoolean()
  listened?: boolean;
}
