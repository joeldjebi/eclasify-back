import { Transform } from 'class-transformer';
import {
  IsIn,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

/** Pièces justificatives demandées pour vérifier un ministère. */
export const DOCUMENT_TYPES = [
  'STATUTS',
  'RECEPISSE',
  'PIECE_IDENTITE_RESPONSABLE',
  'AUTRE',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

/** Pièces attendues pour une vérification complète (AUTRE est facultative). */
export const REQUIRED_DOCUMENT_TYPES: DocumentType[] = [
  'STATUTS',
  'RECEPISSE',
  'PIECE_IDENTITE_RESPONSABLE',
];

export class UploadDocumentDto {
  /** STATUTS, RECEPISSE, PIECE_IDENTITE_RESPONSABLE ou AUTRE */
  @IsIn(DOCUMENT_TYPES, {
    message: `type : ${DOCUMENT_TYPES.join(', ')}.`,
  })
  type!: DocumentType;
}

export class ReviewDocumentDto {
  /** ACCEPTED (accepté), REJECTED (refusé, motif obligatoire) ou PENDING (remettre en attente) */
  @IsIn(['ACCEPTED', 'REJECTED', 'PENDING'])
  status!: 'ACCEPTED' | 'REJECTED' | 'PENDING';

  /** Motif, lu par l'église : obligatoire pour un refus */
  @ValidateIf(
    (o: ReviewDocumentDto) => o.status === 'REJECTED' || o.note !== undefined,
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3, { message: 'Indiquez le motif (3 caractères au moins).' })
  @MaxLength(500)
  note?: string;
}
