import { plainToInstance } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
  ValidateIf,
  validateSync,
} from 'class-validator';

export enum NodeEnv {
  Development = 'development',
  Test = 'test',
  Staging = 'staging',
  Production = 'production',
}

class EnvironmentVariables {
  @IsEnum(NodeEnv)
  NODE_ENV: NodeEnv = NodeEnv.Development;

  @IsInt()
  @Min(1)
  PORT: number = 3000;

  @IsString()
  DATABASE_URL!: string;

  @IsString()
  @MinLength(32)
  JWT_ACCESS_SECRET!: string;

  @IsString()
  JWT_ACCESS_TTL: string = '15m';

  @IsInt()
  @Min(1)
  JWT_REFRESH_TTL_DAYS: number = 30;

  @IsString()
  @MinLength(32)
  OTP_SECRET!: string;

  @IsInt()
  @Min(1)
  @Max(30)
  OTP_TTL_MINUTES: number = 5;

  @IsInt()
  @Min(1)
  @Max(10)
  OTP_MAX_ATTEMPTS: number = 5;

  // Code OTP universel, pour le développement et les tests uniquement.
  // Interdit en production (voir validateEnv).
  @IsOptional()
  @Matches(/^\d{4}$/)
  OTP_DEFAULT_CODE?: string;

  // ── Sécurité HTTP ──
  /** Origines web autorisées à appeler l'API (back-office), séparées par des virgules */
  @IsString()
  CORS_ORIGINS: string = 'http://localhost:5173';

  /** Nombre de proxys de confiance devant l'API (0 en local, 1 derrière un répartiteur de charge) */
  @IsInt()
  @Min(0)
  @Max(5)
  TRUST_PROXY: number = 0;

  // ── Stockage des fichiers ──
  @IsIn(['local', 's3'])
  STORAGE_DRIVER: 'local' | 's3' = 'local';

  /** Adresse publique de l'API, utilisée pour les liens de fichiers (mode local) */
  @IsString()
  PUBLIC_API_URL: string = 'http://localhost:3000';

  /** Durée de validité des liens de lecture, en minutes */
  @IsInt()
  @Min(1)
  MEDIA_URL_TTL_MINUTES: number = 360;

  // Mode local (développement)
  @IsString()
  STORAGE_LOCAL_PATH: string = './storage';

  @ValidateIf((e: EnvironmentVariables) => e.STORAGE_DRIVER === 'local')
  @IsString()
  @MinLength(32)
  STORAGE_SIGNING_SECRET?: string;

  // Mode S3 (AWS S3, Cloudflare R2, MinIO)
  @ValidateIf((e: EnvironmentVariables) => e.STORAGE_DRIVER === 's3')
  @IsString()
  S3_BUCKET?: string;

  @IsOptional()
  @IsString()
  S3_ENDPOINT?: string;

  @IsString()
  S3_REGION: string = 'auto';

  /** Dossier racine dans le bucket (utile si le bucket est partagé) */
  @IsOptional()
  @Matches(/^[a-z0-9][a-z0-9/_-]*$/)
  S3_KEY_PREFIX?: string;

  @ValidateIf((e: EnvironmentVariables) => e.STORAGE_DRIVER === 's3')
  @IsString()
  S3_ACCESS_KEY_ID?: string;

  @ValidateIf((e: EnvironmentVariables) => e.STORAGE_DRIVER === 's3')
  @IsString()
  S3_SECRET_ACCESS_KEY?: string;

  // ── Partages et classements ──
  /** Adresse publique des liens de partage (sans « / » final) ; par défaut PUBLIC_API_URL + « /s » */
  @IsOptional()
  @IsString()
  PUBLIC_SHARE_BASE_URL?: string;

  /** Début des liens profonds de l'app, ex : eclesify://app (→ eclesify://app/t/<id>) */
  @IsString()
  APP_DEEP_LINK_BASE: string = 'eclesify://app';

  /** Liens des stores affichés sur la page de partage (facultatifs tant que l'app n'est pas publiée) */
  @IsOptional()
  @IsString()
  ANDROID_STORE_URL?: string;

  @IsOptional()
  @IsString()
  IOS_STORE_URL?: string;

  /** Clé des empreintes (IP, appareil) ; par défaut dérivée de JWT_ACCESS_SECRET */
  @IsOptional()
  @IsString()
  @MinLength(32)
  ANALYTICS_HASH_SECRET?: string;

  /** Durée du cache des classements, en secondes (0 = pas de cache) */
  @IsInt()
  @Min(0)
  @Max(3600)
  RANKINGS_CACHE_TTL_SEC: number = 300;
}

export type Env = EnvironmentVariables;

export function validateEnv(config: Record<string, unknown>): Env {
  // Une variable vide (ex. OTP_DEFAULT_CODE=) compte comme absente
  const cleaned = Object.fromEntries(
    Object.entries(config).filter(([, v]) => v !== ''),
  );
  const env = plainToInstance(EnvironmentVariables, cleaned, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(env, { skipMissingProperties: false });
  if (errors.length > 0) {
    const details = errors
      .map(
        (e) =>
          `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`,
      )
      .join('\n');
    throw new Error(`Configuration invalide :\n${details}`);
  }
  if (
    env.NODE_ENV === NodeEnv.Production &&
    env.CORS_ORIGINS.split(',').some((o) => o.trim() === '*')
  ) {
    throw new Error('CORS_ORIGINS="*" est interdit en production.');
  }
  if (env.NODE_ENV === NodeEnv.Production && env.OTP_DEFAULT_CODE) {
    throw new Error(
      'OTP_DEFAULT_CODE est interdit en production : retirez-le de la configuration.',
    );
  }
  return env;
}
