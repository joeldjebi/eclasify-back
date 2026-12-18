import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { SORT_ORDERS } from '../../common/dto/sort-query';
import type { SortOrder } from '../../common/dto/sort-query';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import {
  OrderStatus,
  ProductCategory,
  ProductStatus,
} from '../../generated/prisma/client';
import { EXTERNAL_IMAGE_MAX_LENGTH } from '../../common/external-image/external-image';
import { HARD_MAX_PER_ORDER, MAX_IMAGES } from '../shop-rules';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

// ── Catalogue (ministère) ──

export class VariantInputDto {
  @ApiProperty({ example: 'Standard', maxLength: 80 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiProperty({ description: 'Prix dans la devise du pays du ministère' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  price!: number;
}

export class CreateProductDto {
  @ApiProperty({ maxLength: 160 })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiProperty({ enum: ProductCategory })
  @IsEnum(ProductCategory)
  category!: ProductCategory;

  @ApiProperty({
    description: `Photos : clés (renvoyées par l'envoi d'image) ou liens https://, 1 à ${MAX_IMAGES}, la première est la principale`,
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_IMAGES)
  @IsString({ each: true })
  @MaxLength(EXTERNAL_IMAGE_MAX_LENGTH, { each: true })
  images!: string[];

  @ApiPropertyOptional({ description: 'Quantité maximale par commande' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(HARD_MAX_PER_ORDER)
  maxPerOrder?: number;

  @ApiProperty({
    type: [VariantInputDto],
    description: 'Au moins une variante',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  variants!: VariantInputDto[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  teachingIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  seriesIds?: string[];
}

export class UpdateProductDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  title?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string | null;

  @ApiPropertyOptional({ enum: ProductCategory })
  @IsOptional()
  @IsEnum(ProductCategory)
  category?: ProductCategory;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_IMAGES)
  @IsString({ each: true })
  @MaxLength(EXTERNAL_IMAGE_MAX_LENGTH, { each: true })
  images?: string[];

  @ApiPropertyOptional({ nullable: true, description: 'null = pas de limite' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(HARD_MAX_PER_ORDER)
  maxPerOrder?: number | null;

  @ApiPropertyOptional({
    type: [String],
    description: 'Remplace la liste des enseignements liés',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  teachingIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Remplace la liste des séries liées',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  seriesIds?: string[];
}

export class UpdateVariantDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  price?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1000)
  position?: number;
}

export class ProductListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ProductStatus })
  @IsOptional()
  @IsEnum(ProductStatus)
  status?: ProductStatus;

  @ApiPropertyOptional({ enum: ProductCategory })
  @IsOptional()
  @IsEnum(ProductCategory)
  category?: ProductCategory;

  @ApiPropertyOptional({ description: 'Recherche dans le titre' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

// ── Stock ──

export class SetStockDto {
  @ApiProperty()
  @IsUUID()
  variantId!: string;

  @ApiProperty()
  @IsUUID()
  branchId!: string;

  @ApiProperty({ description: 'Quantité disponible (valeur absolue)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  quantity!: number;
}

export class AdjustStockDto {
  @ApiProperty()
  @IsUUID()
  variantId!: string;

  @ApiProperty()
  @IsUUID()
  branchId!: string;

  @ApiProperty({ description: 'Ajout (positif) ou retrait (négatif)' })
  @Type(() => Number)
  @IsInt()
  @Min(-1_000_000)
  @Max(1_000_000)
  delta!: number;
}

// ── Commandes ──

export class CreateOrderDto {
  @ApiProperty()
  @IsUUID()
  variantId!: string;

  @ApiProperty({ description: 'Branche de retrait (avec du stock)' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(HARD_MAX_PER_ORDER)
  quantity!: number;

  /** Où revenir après le paiement : le site (par défaut) ou l'app mobile. */
  @ApiPropertyOptional({ enum: ['web', 'app'] })
  @IsOptional()
  @IsIn(['web', 'app'])
  client?: 'web' | 'app';

  /** Canal de paiement (code renvoyé par le devis) : obligatoire avec FineoPay PSP, ignoré avec FineoPay Lien. */
  @ApiPropertyOptional({ description: 'Canal de paiement (FineoPay PSP)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  channel?: string;
}

export class ShopQuoteQueryDto {
  @ApiProperty()
  @IsUUID()
  variantId!: string;

  @ApiProperty()
  @IsUUID()
  branchId!: string;

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(HARD_MAX_PER_ORDER)
  quantity!: number;

  @ApiPropertyOptional({
    description:
      'Canal de paiement choisi (FineoPay PSP) ; ignoré avec FineoPay Lien',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  channel?: string;
}

export class MyOrdersQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  cursor?: string;
}

const ORDER_SORTS = ['createdAt', 'paidAt', 'total', 'number'] as const;

export class OrgOrderListQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: OrderStatus })
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Début inclus (ISO 8601)' })
  @IsOptional()
  @IsDateString({}, { message: 'Date invalide (format ISO 8601).' })
  from?: string;

  @ApiPropertyOptional({ description: 'Fin exclue (ISO 8601)' })
  @IsOptional()
  @IsDateString({}, { message: 'Date invalide (format ISO 8601).' })
  to?: string;

  @ApiPropertyOptional({ description: 'N° de commande, nom ou téléphone' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: ORDER_SORTS })
  @IsOptional()
  @IsIn(ORDER_SORTS)
  sort?: (typeof ORDER_SORTS)[number];

  @ApiPropertyOptional({ enum: SORT_ORDERS })
  @IsOptional()
  @IsIn(SORT_ORDERS)
  order?: SortOrder;
}

export class PickupDto {
  @ApiPropertyOptional({ description: 'Code de retrait à 6 caractères' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(4)
  @MaxLength(12)
  code?: string;

  @ApiPropertyOptional({ description: 'Jeton signé du QR (pickupToken)' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  token?: string;
}

// ── Super Admin ──

export class AdminProductListQueryDto extends ProductListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  organizationId?: string;

  @ApiPropertyOptional({
    description: 'true : masqués seulement ; false : visibles',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  hidden?: boolean;
}

export class HideProductDto {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class AdminOrderListQueryDto extends OrgOrderListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}
