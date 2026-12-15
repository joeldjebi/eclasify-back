import { PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { THEME_SLUG_PATTERN } from '../../teachings/dto/teachings-query.dto';
import { NEED_ICON_KEYS, type NeedIconKey } from '../need-icons';

const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/** Traduction facultative : chaîne vide ou null = « à traduire » (repli sur le français). */
const trimOrNull = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || null : value,
  );

/** Besoin « Pour ce que vous vivez » (Super Admin). */
export class CreateNeedDto {
  /** Identifiant lisible, ex : « deuil » ; généré à partir du libellé court s'il manque */
  @IsOptional()
  @trim()
  @Matches(THEME_SLUG_PATTERN, {
    message: 'slug : minuscules, chiffres et tirets uniquement.',
  })
  @MaxLength(60)
  slug?: string;

  /** Libellé court (pastille), ex : « Deuil » */
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  shortLabel!: string;

  /** Libellé court anglais, ex : « Grief » ; vide ou null : à traduire */
  @IsOptional()
  @trimOrNull()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(40)
  shortLabelEn?: string | null;

  /** Phrase complète, ex : « Je traverse un deuil » */
  @trim()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  label!: string;

  /** Phrase anglaise, ex : « I'm grieving » ; vide ou null : à traduire */
  @IsOptional()
  @trimOrNull()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  labelEn?: string | null;

  /** Icône, parmi celles que connaissent l'app et le site */
  @IsIn(NEED_ICON_KEYS, { message: 'iconKey : icône inconnue.' })
  iconKey!: NeedIconKey;

  /** Thème ouvert par la pastille */
  @IsUUID('all')
  themeId!: string;

  /** Position (croissante) ; à la fin de la liste par défaut */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateNeedDto extends PartialType(CreateNeedDto) {}

export class ReorderNeedsDto {
  /** Identifiants des besoins, dans le nouvel ordre d'affichage */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids!: string[];
}
