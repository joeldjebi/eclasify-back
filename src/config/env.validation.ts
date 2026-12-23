import { plainToInstance } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
  ValidateIf,
  validateSync,
} from 'class-validator';

export type SmsDriverName = 'log' | 'orange' | 'twilio' | 'http' | 'mtarget';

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

  /**
   * Comptes de revue des stores (Apple App Review, Google Play) : numéros au format
   * international séparés par des virgules (ex. +2250100000001). Pour eux seuls, aucun SMS
   * n'est envoyé et le code est REVIEW_OTP_CODE. Autorisé en production.
   */
  @IsOptional()
  @Matches(/^\+\d{8,15}(,\+\d{8,15})*$/)
  REVIEW_PHONES?: string;

  /** Code fixe des numéros de REVIEW_PHONES (même longueur que OTP_LENGTH). */
  @IsOptional()
  @Matches(/^(\d{4}|\d{6})$/)
  REVIEW_OTP_CODE?: string;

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
  @IsIn(['log', 'orange', 'twilio', 'http', 'mtarget'])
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

  // MTarget (developers.mtarget.fr/api-sms) — SMS_DRIVER=mtarget
  @ValidateIf((e: EnvironmentVariables) => e.SMS_DRIVER === 'mtarget')
  @Matches(/^https?:\/\/\S+$/)
  MTARGET_URL?: string;

  @ValidateIf((e: EnvironmentVariables) => e.SMS_DRIVER === 'mtarget')
  @IsString()
  MTARGET_USERNAME?: string;

  @ValidateIf((e: EnvironmentVariables) => e.SMS_DRIVER === 'mtarget')
  @IsString()
  MTARGET_PASSWORD?: string;

  /** Expéditeur (11 caractères alphanumériques max.), ex : TOOAUTO */
  @ValidateIf((e: EnvironmentVariables) => e.SMS_DRIVER === 'mtarget')
  @Matches(/^[A-Za-z0-9 ]{1,11}$/)
  MTARGET_SENDER?: string;

  /** Délai maximal d'un appel MTarget, en secondes */
  @IsInt()
  @Min(1)
  @Max(120)
  MTARGET_TIMEOUT: number = 30;

  /** false : certificat TLS de MTarget non vérifié (risqué ; limité à cette requête) */
  @IsBoolean()
  MTARGET_VERIFY_SSL: boolean = true;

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

  // ── Notifications push (Firebase Cloud Messaging, API HTTP v1) ──
  /**
   * Pilote : log (aucun appel réel, écrit dans les journaux) ou fcm. Par défaut : log en
   * développement et en tests, fcm ailleurs (fonction « indisponible » tant que les
   * identifiants Firebase ne sont pas renseignés ; l'API démarre quand même).
   */
  @IsOptional()
  @IsIn(['log', 'fcm'])
  PUSH_DRIVER?: 'log' | 'fcm';

  /** Identifiant du projet Firebase, ex : eclesify-30049 */
  @IsOptional()
  @Matches(/^[a-z][a-z0-9-]{3,}$/)
  FIREBASE_PROJECT_ID?: string;

  /** Chemin du JSON du compte de service (hors du dépôt, chmod 600) */
  @IsOptional()
  @IsString()
  FIREBASE_SERVICE_ACCOUNT_FILE?: string;

  /** Alternative au fichier : le JSON du compte de service encodé en base64 */
  @IsOptional()
  @IsString()
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;

  /** Délai maximal d'un appel réseau vers Firebase / Google, en millisecondes */
  @IsInt()
  @Min(1000)
  @Max(60_000)
  PUSH_TIMEOUT_MS: number = 10_000;

  /** Interrupteur de la file des notifications (false : elles restent en attente) */
  @IsBoolean()
  PUSH_WORKER: boolean = true;

  /** Appareils traités par lot (500 au maximum : limite de FCM pour les envois groupés) */
  @IsInt()
  @Min(1)
  @Max(500)
  PUSH_BATCH_SIZE: number = 500;

  /** Anti-abus : campagnes push qu'un même Super Admin peut lancer par 24 h */
  @IsInt()
  @Min(1)
  @Max(1000)
  PUSH_MAX_CAMPAIGNS_PER_DAY: number = 20;

  /**
   * Notifications automatiques (nouvel enseignement, live qui démarre). Par défaut : actives
   * partout sauf en tests. false : aucune notification automatique n'est créée.
   */
  @IsOptional()
  @IsBoolean()
  PUSH_AUTO_ENABLED?: boolean;

  /** Plafond d'automatiques par fidèle sur 24 h glissantes (tous types confondus) */
  @IsInt()
  @Min(1)
  @Max(50)
  PUSH_AUTO_MAX_PER_DAY: number = 5;

  /** Fenêtre de regroupement des publications d'une même église, en minutes (0 : aucun regroupement) */
  @IsInt()
  @Min(0)
  @Max(60)
  PUSH_AUTO_GROUP_WINDOW_MIN: number = 3;

  /** Fidèles sans abonnement : seules les N églises et N prédicateurs les plus suivis les concernent (0 : désactivé) */
  @IsInt()
  @Min(0)
  @Max(100)
  PUSH_AUTO_DISCOVERY_TOP: number = 10;

  /**
   * Notifications d'accompagnement (le plus écouté chez ses églises, témoignages sur un message
   * écouté). Par défaut : actives partout sauf en tests.
   */
  @IsOptional()
  @IsBoolean()
  PUSH_COMPANION_ENABLED?: boolean;

  /** Plafond d'accompagnement envoyé par le serveur, par fidèle et par semaine (l'app en envoie autant) */
  @IsInt()
  @Min(0)
  @Max(7)
  PUSH_COMPANION_MAX_PER_WEEK: number = 2;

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

  /**
   * Cache des images (pochettes, affiches, logos, avatars) sur le disque du serveur, devant le
   * stockage S3 lent à répondre. « auto » : actif avec STORAGE_DRIVER=s3 ; « off » : liens directs.
   */
  @IsIn(['auto', 'on', 'off'])
  IMAGE_CACHE: 'auto' | 'on' | 'off' = 'auto';

  /** Dossier du cache d'images */
  @IsString()
  IMAGE_CACHE_PATH: string = './var/image-cache';

  /** Taille maximale du cache d'images, en Mo (les moins utilisées partent en premier) */
  @IsInt()
  @Min(50)
  IMAGE_CACHE_MAX_MB: number = 5120;

  /** Dossier du cache des débuts de lecture (playlists, fichier d'initialisation, premiers segments HLS) ; actif comme IMAGE_CACHE */
  @IsString()
  MEDIA_CACHE_PATH: string = './var/media-cache';

  /** Taille maximale du cache des débuts de lecture, en Mo */
  @IsInt()
  @Min(50)
  MEDIA_CACHE_MAX_MB: number = 5120;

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

  // ── Sous-titres automatiques (whisper.cpp sur le serveur + traduction par l'API Claude) ──
  /** Désactivé par défaut : la fonction est alors simplement indisponible */
  @IsBoolean()
  SUBTITLES_ENABLED: boolean = false;

  /** Chemin de whisper-cli (whisper.cpp) */
  @IsOptional()
  @IsString()
  WHISPER_BIN?: string;

  /** Fichier du modèle ggml (ex : ggml-large-v3-turbo-q5_0.bin) */
  @IsOptional()
  @IsString()
  WHISPER_MODEL?: string;

  /**
   * Modèle de détection de parole (VAD Silero, ex : ggml-silero-v5.1.2.bin) : whisper ne transcrit que
   * les passages parlés, ce qui évite les phrases inventées sur la musique ou le silence. Facultatif.
   */
  @IsOptional()
  @IsString()
  WHISPER_VAD_MODEL?: string;

  /** Threads de whisper ; défaut : la moitié des cœurs du serveur */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(64)
  WHISPER_THREADS?: number;

  /** Clé de l'API Claude (traduction fr ↔ en des sous-titres) */
  @IsOptional()
  @IsString()
  ANTHROPIC_API_KEY?: string;

  /** Modèle Claude de traduction */
  @IsString()
  SUBTITLES_TRANSLATION_MODEL: string = 'claude-opus-5-5';

  /**
   * Traducteur des sous-titres : `auto` (Claude si ANTHROPIC_API_KEY, sinon le traducteur local
   * gratuit), `claude`, `local` (Argos Translate sur le serveur) ou `none` (langue parlée seulement).
   */
  @IsIn(['auto', 'claude', 'local', 'none'])
  SUBTITLES_TRANSLATOR: 'auto' | 'claude' | 'local' | 'none' = 'auto';

  /** Python de l'environnement où Argos Translate est installé (ex : /opt/argos/bin/python) */
  @IsOptional()
  @IsString()
  ARGOS_PYTHON?: string;

  /** Dossier des modèles Argos (fr→en, en→fr), ex : /opt/argos/packages */
  @IsOptional()
  @IsString()
  ARGOS_PACKAGES_DIR?: string;

  /** Génération automatique : seulement les médias créés depuis N jours (0 = tous, rattrapage de l'existant) */
  @IsInt()
  @Min(0)
  SUBTITLES_AUTO_MAX_AGE_DAYS: number = 3;

  // ── Doublage humain (piste audio fournie par l'église, voir docs/doublage.md) ──
  /** Actif par défaut ; la fonction reste indisponible (enabled=false) si ffmpeg est absent */
  @IsBoolean()
  DUBBING_ENABLED: boolean = true;

  // ── Doublage automatique (voix de synthèse Kokoro sur le serveur, gratuite) ──
  /** Actif par défaut ; indisponible (auto.enabled=false) si Kokoro n'est pas installé */
  @IsBoolean()
  DUBBING_AI_ENABLED: boolean = true;

  /** Python de l'environnement où kokoro-onnx est installé (ex : /opt/kokoro/venv/bin/python) */
  @IsOptional()
  @IsString()
  KOKORO_PYTHON?: string;

  /** Dossier du modèle Kokoro v1.0 (kokoro-v1.0.onnx, voices-v1.0.bin), ex : /opt/kokoro/models */
  @IsOptional()
  @IsString()
  KOKORO_MODELS_DIR?: string;

  /**
   * Dossier temporaire où un fichier peut être exécuté (la prononciation y charge espeak-ng) : à
   * renseigner si /tmp est monté « noexec », ex : /home/eclesify/app/kokoro-tmp
   */
  @IsOptional()
  @IsString()
  KOKORO_TMPDIR?: string;

  /** Cœurs utilisés par la voix de synthèse (priorité basse) */
  @IsInt()
  @Min(1)
  @Max(64)
  KOKORO_THREADS: number = 4;

  /** Doublage automatique publié dès qu'il est prêt ; false : l'église doit l'écouter puis le publier */
  @IsBoolean()
  DUBBING_AI_AUTO_PUBLISH: boolean = true;

  /**
   * Chaque message est doublé d'office dans l'autre langue dès que ses sous-titres traduits sont
   * prêts (décidé le 2026-12-21) ; false : seulement à la demande de l'église
   */
  @IsBoolean()
  DUBBING_AI_AUTO: boolean = true;

  // ── Import d'enseignements existants (podcast RSS, liste de liens) ──

  /** Tâche de fond d'import (téléchargement des épisodes, synchronisation des podcasts) */
  @IsBoolean()
  IMPORTS_ENABLED: boolean = true;

  /**
   * Autorise les adresses du réseau local (127.0.0.1, 10.x…) : tests uniquement. En production,
   * un lien vers le réseau interne du serveur est toujours refusé.
   */
  @IsBoolean()
  IMPORT_ALLOW_PRIVATE_HOSTS: boolean = false;

  /** Intervalle de synchronisation des podcasts (nouveaux épisodes), en heures */
  @IsInt()
  @Min(1)
  @Max(168)
  IMPORT_SYNC_HOURS: number = 6;

  /** Durée maximale du téléchargement d'un épisode, en minutes */
  @IsInt()
  @Min(1)
  @Max(180)
  IMPORT_DOWNLOAD_TIMEOUT_MIN: number = 30;

  /** Voix du doublage lancé d'office : male ou female */
  @IsIn(['male', 'female'])
  DUBBING_AI_AUTO_VOICE: 'male' | 'female' = 'male';

  /** Volume du son d'origine sous la voix doublée, de 0 (voix seule) à 0,5 ; 0,12 = fond discret */
  @IsNumber()
  @Min(0)
  @Max(0.5)
  DUBBING_AI_BACKGROUND_VOLUME: number = 0.12;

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

  // ── Paiements des semences (FineoPay) ──
  /** Adresse de l'API FineoPay, sans « / » final. Se termine par /dev en test, voir deploy/README.md */
  @IsOptional()
  @Matches(/^https?:\/\/\S+$/)
  FINEOPAY_BASE_URL?: string;

  /** Chemin de création d'un lien de paiement, ajouté à FINEOPAY_BASE_URL */
  @IsString()
  @Matches(/^\/\S*$/)
  FINEOPAY_CHECKOUT_PATH: string = '/checkout-link';

  /** Code business du compte marchand chez FineoPay */
  @IsOptional()
  @IsString()
  FINEOPAY_BUSINESS_CODE?: string;

  /** Clé API (secret, saisie sur le serveur) */
  @IsOptional()
  @IsString()
  FINEOPAY_API_KEY?: string;

  /** Jeton qui authentifie les notifications de FineoPay (secret, 16 caractères min.) */
  @IsOptional()
  @IsString()
  @MinLength(16)
  FINEOPAY_CALLBACK_TOKEN?: string;

  /**
   * Chemin du détail d'une transaction FineoPay (« {reference} » = référence TRX… reçue) : chaque
   * notification de succès est revérifiée par cette route avant de valider le paiement.
   */
  @IsString()
  @Matches(/^\/\S*$/)
  FINEOPAY_STATUS_PATH: string = '/transactions/{reference}';

  /** Délai maximal d'un appel à FineoPay, en millisecondes */
  @IsInt()
  @Min(1000)
  @Max(60_000)
  FINEOPAY_TIMEOUT_MS: number = 15_000;

  /** FineoPay PSP (second agrégateur) : adresse de l'API, ex. https://psp-api.fineopay.com/api/v1 */
  @IsOptional()
  @Matches(/^https?:\/\/\S+$/)
  FINEOPAY_PSP_BASE_URL?: string;

  /** FineoPay PSP : clé API (secret, saisie sur le serveur) */
  @IsOptional()
  @IsString()
  FINEOPAY_PSP_API_KEY?: string;

  /** FineoPay PSP : environnement envoyé dans l'en-tête x-environment */
  @IsOptional()
  @IsIn(['sandbox', 'live'])
  FINEOPAY_PSP_ENVIRONMENT?: 'sandbox' | 'live';

  /** FineoPay PSP : secret de signature des webhooks (HMAC-SHA256), non documenté par FineoPay */
  @IsOptional()
  @IsString()
  @MinLength(8)
  FINEOPAY_PSP_WEBHOOK_SECRET?: string;

  /** Un paiement resté en attente plus longtemps passe en EXPIRED, en minutes */
  @IsInt()
  @Min(10)
  @Max(1440)
  FINEOPAY_PENDING_TTL_MINUTES: number = 120;

  /**
   * Devises encaissables par FineoPay, séparées par des virgules (devise du compte marchand).
   * FineoPay ignore la devise envoyée : un pays dans une autre devise (ex. EUR) est refusé au
   * paiement plutôt que débité en XOF.
   */
  @IsString()
  FINEOPAY_CURRENCIES: string = 'XOF';

  /** Adresse du site des fidèles (retour du paiement), sans « / » final */
  @IsString()
  PUBLIC_WEB_URL: string = 'https://eclesify.com';
}

export type Env = EnvironmentVariables;

export function validateEnv(config: Record<string, unknown>): Env {
  // Une variable vide (ex. OTP_DEFAULT_CODE=) compte comme absente
  const cleaned = Object.fromEntries(
    Object.entries(config).filter(([, v]) => v !== ''),
  );
  // « true »/« false » → booléen (la conversion implicite ferait de « false » un vrai)
  if (typeof cleaned.MTARGET_VERIFY_SSL === 'string') {
    cleaned.MTARGET_VERIFY_SSL = cleaned.MTARGET_VERIFY_SSL !== 'false';
  }
  if (typeof cleaned.MAIL_SECURE === 'string') {
    cleaned.MAIL_SECURE = cleaned.MAIL_SECURE === 'true';
  }
  if (typeof cleaned.MAIL_CAMPAIGN_WORKER === 'string') {
    cleaned.MAIL_CAMPAIGN_WORKER = cleaned.MAIL_CAMPAIGN_WORKER === 'true';
  }
  if (typeof cleaned.PUSH_WORKER === 'string') {
    cleaned.PUSH_WORKER = cleaned.PUSH_WORKER === 'true';
  }
  if (typeof cleaned.PUSH_AUTO_ENABLED === 'string') {
    cleaned.PUSH_AUTO_ENABLED = cleaned.PUSH_AUTO_ENABLED === 'true';
  }
  if (typeof cleaned.PUSH_COMPANION_ENABLED === 'string') {
    cleaned.PUSH_COMPANION_ENABLED = cleaned.PUSH_COMPANION_ENABLED === 'true';
  }
  if (typeof cleaned.SUBTITLES_ENABLED === 'string') {
    cleaned.SUBTITLES_ENABLED = cleaned.SUBTITLES_ENABLED === 'true';
  }
  if (typeof cleaned.DUBBING_ENABLED === 'string') {
    cleaned.DUBBING_ENABLED = cleaned.DUBBING_ENABLED === 'true';
  }
  if (typeof cleaned.DUBBING_AI_AUTO_PUBLISH === 'string') {
    cleaned.DUBBING_AI_AUTO_PUBLISH =
      cleaned.DUBBING_AI_AUTO_PUBLISH === 'true';
  }
  if (typeof cleaned.DUBBING_AI_AUTO === 'string') {
    cleaned.DUBBING_AI_AUTO = cleaned.DUBBING_AI_AUTO === 'true';
  }
  for (const key of [
    'IMPORTS_ENABLED',
    'IMPORT_ALLOW_PRIVATE_HOSTS',
  ] as const) {
    if (typeof cleaned[key] === 'string')
      cleaned[key] = cleaned[key] === 'true';
  }
  if (typeof cleaned.DUBBING_AI_ENABLED === 'string') {
    cleaned.DUBBING_AI_ENABLED = cleaned.DUBBING_AI_ENABLED === 'true';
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
  if (Boolean(env.REVIEW_PHONES) !== Boolean(env.REVIEW_OTP_CODE)) {
    throw new Error(
      'REVIEW_PHONES et REVIEW_OTP_CODE vont ensemble : renseignez les deux ou aucun.',
    );
  }
  if (env.REVIEW_OTP_CODE && env.REVIEW_OTP_CODE.length !== env.OTP_LENGTH) {
    throw new Error(
      `REVIEW_OTP_CODE doit compter ${env.OTP_LENGTH} chiffres (OTP_LENGTH).`,
    );
  }
  if (env.OTP_DEFAULT_CODE && env.OTP_DEFAULT_CODE.length !== env.OTP_LENGTH) {
    throw new Error(
      `OTP_DEFAULT_CODE doit compter ${env.OTP_LENGTH} chiffres (OTP_LENGTH).`,
    );
  }
  if (env.NODE_ENV === NodeEnv.Production && env.SMS_DRIVER === 'log') {
    throw new Error(
      'SMS_DRIVER=log est interdit en production : choisissez orange, twilio, http ou mtarget et renseignez ses variables.',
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
  if (
    env.FINEOPAY_API_KEY &&
    (!env.FINEOPAY_BASE_URL ||
      !env.FINEOPAY_BUSINESS_CODE ||
      !env.FINEOPAY_CALLBACK_TOKEN)
  ) {
    throw new Error(
      'FineoPay : FINEOPAY_API_KEY exige aussi FINEOPAY_BASE_URL, FINEOPAY_BUSINESS_CODE et FINEOPAY_CALLBACK_TOKEN.',
    );
  }
  if (
    env.NODE_ENV === NodeEnv.Production &&
    env.FINEOPAY_BASE_URL &&
    !env.FINEOPAY_BASE_URL.startsWith('https://')
  ) {
    throw new Error('FINEOPAY_BASE_URL doit être en https:// en production.');
  }
  if (
    env.NODE_ENV === NodeEnv.Production &&
    env.FINEOPAY_PSP_BASE_URL &&
    !env.FINEOPAY_PSP_BASE_URL.startsWith('https://')
  ) {
    throw new Error(
      'FINEOPAY_PSP_BASE_URL doit être en https:// en production.',
    );
  }
  return env;
}
