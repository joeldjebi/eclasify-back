import { plainToInstance } from 'class-transformer';
import {
  IsBoolean,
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

export type SmsDriverName = 'log' | 'orange' | 'twilio' | 'http';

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

  /**
   * Nombre de chiffres des codes SMS (4 par défaut). 6 est recommandé en production
   * (10 000 → 1 000 000 combinaisons), mais l'app mobile doit alors afficher 6 cases :
   * ne passer à 6 qu'avec une version de l'app qui le gère (voir deploy/README.md).
   */
  @IsInt()
  @IsIn([4, 6])
  OTP_LENGTH: number = 4;

  // Code OTP universel, pour le développement et les tests uniquement.
  // Interdit en production (voir validateEnv). Même longueur que OTP_LENGTH.
  @IsOptional()
  @Matches(/^(\d{4}|\d{6})$/)
  OTP_DEFAULT_CODE?: string;

  /** Délai minimal entre deux codes pour un même numéro, en secondes */
  @IsInt()
  @Min(0)
  @Max(600)
  OTP_RESEND_COOLDOWN_SEC: number = 60;

  /** Nombre maximal de codes par numéro et par heure */
  @IsInt()
  @Min(1)
  @Max(50)
  OTP_MAX_PER_HOUR: number = 5;

  // ── Envoi des SMS ──
  /** log (écrit dans les journaux, interdit en production), orange, twilio ou http */
  @IsIn(['log', 'orange', 'twilio', 'http'])
  SMS_DRIVER: SmsDriverName = 'log';

  /** Délai maximal d'un appel au fournisseur SMS, en millisecondes */
  @IsInt()
  @Min(1000)
  @Max(60_000)
  SMS_TIMEOUT_MS: number = 10_000;

  // Orange SMS API (developer.orange.com) : identifiants de l'application « MyApps »
  @ValidateIf((e: EnvironmentVariables) => e.SMS_DRIVER === 'orange')
  @IsString()
  ORANGE_SMS_CLIENT_ID?: string;

  @ValidateIf((e: EnvironmentVariables) => e.SMS_DRIVER === 'orange')
  @IsString()
  ORANGE_SMS_CLIENT_SECRET?: string;

  /** Numéro expéditeur du contrat Orange, ex : tel:+2250000 (Côte d'Ivoire) */
  @ValidateIf((e: EnvironmentVariables) => e.SMS_DRIVER === 'orange')
  @Matches(/^tel:\+\d{4,15}$/)
  ORANGE_SMS_SENDER?: string;

  /** Nom d'expéditeur affiché (validé par Orange, 11 caractères max.), ex : Eclesify */
  @IsOptional()
  @Matches(/^[A-Za-z0-9 ]{1,11}$/)
  ORANGE_SMS_SENDER_NAME?: string;

  // Twilio
  @ValidateIf((e: EnvironmentVariables) => e.SMS_DRIVER === 'twilio')
  @Matches(/^AC[0-9a-fA-F]{32}$/)
  TWILIO_ACCOUNT_SID?: string;

  @ValidateIf((e: EnvironmentVariables) => e.SMS_DRIVER === 'twilio')
  @IsString()
  TWILIO_AUTH_TOKEN?: string;

  /** Numéro ou nom d'expéditeur Twilio (sinon TWILIO_MESSAGING_SERVICE_SID) */
  @IsOptional()
  @IsString()
  TWILIO_FROM?: string;

  @IsOptional()
  @Matches(/^MG[0-9a-fA-F]{32}$/)
  TWILIO_MESSAGING_SERVICE_SID?: string;

  // Passerelle HTTP générique (autre agrégateur) : POST JSON { to, message }
  @ValidateIf((e: EnvironmentVariables) => e.SMS_DRIVER === 'http')
  @Matches(/^https?:\/\/\S+$/)
  SMS_HTTP_URL?: string;

  /** Jeton envoyé en « Authorization: Bearer … » (facultatif) */
  @IsOptional()
  @IsString()
  SMS_HTTP_TOKEN?: string;

  // ── Envoi des e-mails (récupération de compte) ──
  /** log (écrit dans les journaux) ou smtp */
  @IsIn(['log', 'smtp'])
  MAIL_DRIVER: 'log' | 'smtp' = 'log';

  @ValidateIf((e: EnvironmentVariables) => e.MAIL_DRIVER === 'smtp')
  @IsString()
  MAIL_HOST?: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  MAIL_PORT: number = 587;

  /** TLS direct (port 465) ; sinon STARTTLS si le serveur le propose */
  @IsOptional()
  @IsBoolean()
  MAIL_SECURE?: boolean;

  @IsOptional()
  @IsString()
  MAIL_USER?: string;

  @IsOptional()
  @IsString()
  MAIL_PASS?: string;

  /** Expéditeur, ex : "Eclesify <no-reply@eclesify.com>" */
  @IsString()
  MAIL_FROM: string = 'Eclesify <no-reply@eclesify.local>';

  /** Adresse du back-office des églises, utilisée dans les liens des e-mails (sans « / » final) */
  @IsString()
  PRO_APP_URL: string = 'https://pro.eclesify.com';

  /** Adresse de la console Super Admin, utilisée dans les liens des e-mails destinés au Super Admin */
  @IsString()
  SA_APP_URL: string = 'https://sa.eclesify.com';

  /** Campagnes du Super Admin : délai entre deux e-mails, en millisecondes (limites du SMTP) */
  @IsInt()
  @Min(0)
  @Max(600_000)
  MAIL_CAMPAIGN_INTERVAL_MS: number = 2000;

  /** Interrupteur de la file des campagnes (false : les campagnes restent en attente) */
  @IsBoolean()
  MAIL_CAMPAIGN_WORKER: boolean = true;

  // ── Suppression de compte ──
  /** Délai de grâce avant l'anonymisation d'un compte dont la suppression est demandée, en jours */
  @IsInt()
  @Min(1)
  @Max(90)
  ACCOUNT_DELETION_GRACE_DAYS: number = 30;

  // ── Demandes de prière ──
  /**
   * Clé de chiffrement des demandes de prière (AES-256-GCM) : 32 octets en base64
   * (openssl rand -base64 32) ou 64 caractères hexadécimaux. Ne jamais la perdre ni la changer :
   * les demandes déjà chiffrées deviendraient illisibles.
   */
  @IsString()
  @Matches(/^([A-Za-z0-9+/]{43}=|[0-9a-fA-F]{64})$/, {
    message:
      'PRAYER_ENCRYPTION_KEY doit être une clé de 32 octets en base64 (openssl rand -base64 32).',
  })
  PRAYER_ENCRYPTION_KEY!: string;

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

  // ── HLS (streaming adaptatif) ──
  /** Interrupteur : false = plus de HLS pour les nouveaux envois (le rattrapage manuel reste possible) */
  @IsBoolean()
  HLS_ENABLED: boolean = true;

  /** Au démarrage, convertit en HLS (en tâche de fond, un fichier à la fois) les anciens messages prêts */
  @IsBoolean()
  HLS_BACKFILL_ON_BOOT: boolean = false;

  /** Validité des liens des segments HLS, en heures (doit couvrir la plus longue écoute : 3 h) */
  @IsInt()
  @Min(4)
  @Max(168)
  HLS_SEGMENT_URL_TTL_HOURS: number = 12;

  /** Validité du lien de la playlist HLS (jeton lié au média), en minutes */
  @IsInt()
  @Min(10)
  HLS_PLAYLIST_TOKEN_TTL_MINUTES: number = 360;

  /**
   * Audio léger (32 kbps) : « auto » utilise HE-AAC si l'ffmpeg du serveur a libfdk_aac, sinon
   * AAC-LC 48 kbps ; « aac-lc » force le repli ; « he-aac » exige libfdk_aac.
   */
  @IsIn(['auto', 'he-aac', 'aac-lc'])
  HLS_LIGHT_AUDIO_CODEC: 'auto' | 'he-aac' | 'aac-lc' = 'auto';

  /** Threads ffmpeg pour les conversions (serveur partagé : peu) */
  @IsInt()
  @Min(1)
  @Max(16)
  FFMPEG_THREADS: number = 2;

  /** Fichier de verrou : une seule conversion à la fois entre l'API et le script de rattrapage */
  @IsOptional()
  @IsString()
  MEDIA_LOCK_PATH?: string;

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

  // ── Lives ──
  /** Clé YouTube Data API v3 (facultative) : détection automatique du début et de la fin des lives YouTube */
  @IsOptional()
  @IsString()
  YOUTUBE_API_KEY?: string;
}

export type Env = EnvironmentVariables;

export function validateEnv(config: Record<string, unknown>): Env {
  // Une variable vide (ex. OTP_DEFAULT_CODE=) compte comme absente
  const cleaned = Object.fromEntries(
    Object.entries(config).filter(([, v]) => v !== ''),
  );
  // « true »/« false » → booléen (la conversion implicite ferait de « false » un vrai)
  if (typeof cleaned.MAIL_SECURE === 'string') {
    cleaned.MAIL_SECURE = cleaned.MAIL_SECURE === 'true';
  }
  if (typeof cleaned.MAIL_CAMPAIGN_WORKER === 'string') {
    cleaned.MAIL_CAMPAIGN_WORKER = cleaned.MAIL_CAMPAIGN_WORKER === 'true';
  }
  if (typeof cleaned.HLS_ENABLED === 'string') {
    cleaned.HLS_ENABLED = cleaned.HLS_ENABLED === 'true';
  }
  if (typeof cleaned.HLS_BACKFILL_ON_BOOT === 'string') {
    cleaned.HLS_BACKFILL_ON_BOOT = cleaned.HLS_BACKFILL_ON_BOOT === 'true';
  }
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
  if (env.OTP_DEFAULT_CODE && env.OTP_DEFAULT_CODE.length !== env.OTP_LENGTH) {
    throw new Error(
      `OTP_DEFAULT_CODE doit compter ${env.OTP_LENGTH} chiffres (OTP_LENGTH).`,
    );
  }
  if (env.NODE_ENV === NodeEnv.Production && env.SMS_DRIVER === 'log') {
    throw new Error(
      'SMS_DRIVER=log est interdit en production : choisissez orange, twilio ou http et renseignez ses variables.',
    );
  }
  if (
    env.SMS_DRIVER === 'twilio' &&
    !env.TWILIO_FROM &&
    !env.TWILIO_MESSAGING_SERVICE_SID
  ) {
    throw new Error(
      'SMS_DRIVER=twilio : renseignez TWILIO_FROM ou TWILIO_MESSAGING_SERVICE_SID.',
    );
  }
  if (
    env.NODE_ENV === NodeEnv.Production &&
    env.SMS_DRIVER === 'http' &&
    !env.SMS_HTTP_URL?.startsWith('https://')
  ) {
    throw new Error('SMS_HTTP_URL doit être en https:// en production.');
  }
  return env;
}
