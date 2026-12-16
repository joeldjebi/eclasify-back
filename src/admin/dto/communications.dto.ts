import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  MailRecipientStatus,
  VerificationStatus,
} from '../../generated/prisma/client';

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );
const emptyToUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  );

export const AUDIENCE_MODES = ['all', 'filter', 'selection'] as const;

/** Choix des ministères dont les administrateurs reçoivent l'e-mail. */
export class AudienceDto {
  /** all : tous les ministères ; filter : selon les critères ci-dessous ; selection : ministères choisis */
  @IsIn(AUDIENCE_MODES)
  mode!: (typeof AUDIENCE_MODES)[number];

  /** Mode filter : codes ISO des pays (ex : CI, SN) */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @Matches(/^[A-Za-z]{2}$/, { each: true })
  countries?: string[];

  /** Mode filter : statuts de vérification (PENDING, VERIFIED, REJECTED, SUSPENDED) */
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsEnum(VerificationStatus, { each: true })
  verificationStatuses?: VerificationStatus[];

  /** Mode filter : active = au moins un message publié ces 90 derniers jours ; inactive = aucun */
  @IsOptional()
  @IsIn(['active', 'inactive'])
  activity?: 'active' | 'inactive';

  /** Mode selection : identifiants des ministères */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  organizationIds?: string[];
}

export class MessageDto {
  /** Sujet : une seule ligne */
  @trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Matches(/^[^\r\n]*$/)
  subject!: string;

  /** Corps en Markdown (titres, gras, italique, liens, listes) : aucun HTML libre */
  @IsString()
  @MinLength(1)
  @MaxLength(20_000)
  body!: string;
}

export class PreviewDto extends MessageDto {
  /** Langue du gabarit montré (fr par défaut) */
  @IsOptional()
  @IsIn(['fr', 'en'])
  lang?: 'fr' | 'en';
}

export class TestSendDto extends MessageDto {
  @IsOptional()
  @emptyToUndefined()
  @IsEmail()
  replyTo?: string;
}

export class CreateCampaignDto extends TestSendDto {
  @ValidateNested()
  @Type(() => AudienceDto)
  audience!: AudienceDto;
}

export class AudienceRequestDto {
  @ValidateNested()
  @Type(() => AudienceDto)
  audience!: AudienceDto;
}

export class CampaignRecipientsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(MailRecipientStatus)
  status?: MailRecipientStatus;
}
