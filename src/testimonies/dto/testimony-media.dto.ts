import { IsIn, IsOptional } from 'class-validator';

/** Envoi d'une note vocale ou d'une vidéo de témoignage (multipart : `file` et `format`). */
export class UploadTestimonyMediaDto {
  /** VOICE (note vocale, 2 min au maximum) ou VIDEO (vidéo verticale, 90 s au maximum) */
  @IsIn(['VOICE', 'VIDEO'], {
    message: 'Choisissez une note vocale ou une vidéo.',
  })
  format!: 'VOICE' | 'VIDEO';

  /** Durée mesurée par l'appareil, en secondes (indicatif : le serveur mesure lui-même) */
  @IsOptional()
  durationSec?: string;
}
