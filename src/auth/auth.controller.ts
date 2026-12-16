import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { AllowUnverified } from '../common/decorators/allow-unverified.decorator';
import { Public } from '../common/decorators/public.decorator';
import { MEDIA_RULES } from '../media/media-rules';
import { AccountDeletionService } from './account-deletion.service';
import { AuthService } from './auth.service';
import {
  DeleteAccountDto,
  RecoveryCheckDto,
  RecoveryRequestDto,
  RecoveryVerifyDto,
} from './dto/account.dto';
import { EmailAuthService } from './email-auth.service';
import { EmailCodeService } from './email-code.service';
import {
  RequestEmailChangeDto,
  RequestEmailCodeDto,
  VerifyEmailChangeDto,
  VerifyEmailCodeDto,
} from './dto/email-code.dto';
import {
  ForgotPasswordDto,
  ResetPasswordDto,
  VerifyEmailDto,
} from './dto/email-auth.dto';
import { RecoveryService } from './recovery.service';
import { AvatarService } from './avatar.service';
import { LoginDto } from './dto/login.dto';
import { ChangePasswordDto, UpdateProfileDto } from './dto/profile.dto';
import { RefreshDto } from './dto/refresh.dto';
import { RegisterDto } from './dto/register.dto';
import { RequestOtpDto } from './dto/request-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { ProfileService } from './profile.service';
import { TokenService } from './token.service';

@ApiTags('Authentification')
@AllowUnverified()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly profile: ProfileService,
    private readonly avatar: AvatarService,
    private readonly deletion: AccountDeletionService,
    private readonly recovery: RecoveryService,
    private readonly emailAuth: EmailAuthService,
    private readonly emailCode: EmailCodeService,
  ) {}

  /**
   * App mobile : demander un code OTP par SMS. Réponse : `{ phone, message, retryAfterSec }`.
   * Limites : 20 demandes par heure et par adresse IP ; par numéro, un code par minute et
   * 5 par heure (429 avec `retryAfterSec`).
   */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Post('otp/request')
  @HttpCode(200)
  requestOtp(@Body() dto: RequestOtpDto) {
    return this.auth.requestOtp(dto);
  }

  /** App mobile : valider le code et se connecter (le compte est créé si besoin). */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('otp/verify')
  @HttpCode(200)
  verifyOtp(@Body() dto: VerifyOtpDto) {
    return this.auth.verifyOtp(dto);
  }

  /**
   * Site, back-office : recevoir un code à 6 chiffres par e-mail (valable 10 min, 5 essais).
   * Réponse identique que l'adresse ait un compte ou non : `{ message, retryAfterSec, codeLength }`.
   * Limites : 20 demandes par heure et par IP ; par adresse, 1 code par minute et 5 par heure
   * (429 avec `retryAfterSec`). Chaque demande remplace le code précédent.
   */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Post('email-code/request')
  @HttpCode(200)
  requestEmailCode(@Body() dto: RequestEmailCodeDto) {
    return this.emailCode.requestLogin(dto.email);
  }

  /**
   * Site, back-office : valider le code et ouvrir une session (mêmes jetons que l'OTP SMS).
   * Adresse inconnue : le compte est créé. Réponse : `{ accessToken, refreshToken, isNew,
   * profileComplete }` (demander prénom et nom si `profileComplete` est faux).
   * 400 avec `code` : CODE_EXPIRED, CODE_INVALID ou CODE_EXHAUSTED.
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('email-code/verify')
  @HttpCode(200)
  verifyEmailCode(@Body() dto: VerifyEmailCodeDto) {
    return this.emailCode.verifyLogin(dto.email, dto.code);
  }

  /** Back-office : créer un compte par e-mail. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('register')
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  /** Back-office et console Super Admin : connexion par e-mail. */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  // ── Mot de passe oublié et vérification de l'e-mail ───

  /**
   * Mot de passe oublié : envoie un lien à usage unique (valable 1 h) si un compte utilise
   * cette adresse. La réponse est toujours la même, que l'adresse soit connue ou non.
   * Limites : 10 demandes par heure et par adresse IP ; par compte, 1 e-mail par minute et 5 par heure.
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Post('password/forgot')
  @HttpCode(200)
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.emailAuth.forgotPassword(dto.email);
  }

  /**
   * Nouveau mot de passe grâce au lien reçu. Toutes les sessions du compte sont fermées.
   * 400 avec `code` : TOKEN_EXPIRED, TOKEN_USED, TOKEN_REPLACED ou TOKEN_INVALID.
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 900_000 } })
  @Post('password/reset')
  @HttpCode(200)
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.emailAuth.resetPassword(dto.token, dto.password);
  }

  /** Vérifier l'adresse e-mail grâce au lien reçu (valable 24 h, usage unique). */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 900_000 } })
  @Post('email/verify')
  @HttpCode(200)
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.emailAuth.verifyEmail(dto.token);
  }

  /** Renvoyer l'e-mail de vérification (1 par minute et 5 par heure ; 429 avec `retryAfterSec`). */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Post('email/resend')
  @HttpCode(200)
  resendVerification(@CurrentUser() user: AuthUser) {
    return this.emailAuth.resend(user.id);
  }

  /** Renouveler la session (le refresh token utilisé est révoqué). */
  @Public()
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() dto: RefreshDto) {
    return this.tokens.rotate(dto.refreshToken);
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Body() dto: RefreshDto) {
    await this.tokens.revoke(dto.refreshToken);
  }

  @ApiBearerAuth()
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }

  // ── Mon profil ──────────────────────────────

  /**
   * Modifier prénom, nom, e-mail, titre de prédicateur (preacherTitle), bio ou langue
   * (`locale` : fr, en, ou null pour suivre l'appareil).
   */
  @ApiBearerAuth()
  @Patch('me')
  async updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    await this.profile.update(user.id, dto);
    return this.auth.me(user.id);
  }

  /** Définir ou changer son mot de passe (renvoie une nouvelle session ; les autres sont fermées). */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('me/password')
  @HttpCode(200)
  changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.profile.changePassword(user.id, dto);
  }

  /**
   * Ajouter ou changer son e-mail, étape 1 : un code à 6 chiffres part vers la nouvelle adresse.
   * 409 si l'adresse est déjà utilisée par un autre compte ; 429 avec `retryAfterSec`.
   * Réponse : `{ email, retryAfterSec, codeLength }`.
   */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Post('me/email/request')
  @HttpCode(200)
  requestEmailChange(
    @CurrentUser() user: AuthUser,
    @Body() dto: RequestEmailChangeDto,
  ) {
    return this.emailCode.requestChange(user.id, dto.email);
  }

  /**
   * Ajouter ou changer son e-mail, étape 2 : `{ code }` enregistre l'adresse, déjà vérifiée.
   * 400 avec `code` : CODE_EXPIRED, CODE_INVALID ou CODE_EXHAUSTED. Réponse : `{ email, emailVerified }`.
   */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/email/verify')
  @HttpCode(200)
  confirmEmailChange(
    @CurrentUser() user: AuthUser,
    @Body() dto: VerifyEmailChangeDto,
  ) {
    return this.emailCode.confirmChange(user.id, dto.code);
  }

  /** Changer de numéro, étape 1 : recevoir un code sur le nouveau numéro (`retryAfterSec` : délai avant renvoi). */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Post('me/phone/request')
  @HttpCode(200)
  requestPhoneChange(
    @CurrentUser() user: AuthUser,
    @Body() dto: RequestOtpDto,
  ) {
    return this.profile.requestPhoneChange(user.id, dto);
  }

  /** Changer de numéro, étape 2 : confirmer avec le code. */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/phone/verify')
  @HttpCode(200)
  confirmPhoneChange(@CurrentUser() user: AuthUser, @Body() dto: VerifyOtpDto) {
    return this.profile.confirmPhoneChange(user.id, dto);
  }

  /**
   * Définir ou changer sa photo de profil (multipart : champ `file`, JPEG, PNG ou WebP, 5 Mo max).
   * L'image est recadrée en carré 512 px ; renvoie le profil à jour (`avatarUrl` : lien temporaire).
   */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/avatar')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      dest: join(tmpdir(), 'eclesify-uploads'),
      limits: { fileSize: MEDIA_RULES.IMAGE.maxBytes, files: 1 },
    }),
  )
  async setAvatar(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    await this.avatar.set(user.id, file);
    return this.auth.me(user.id);
  }

  /** Retirer sa photo de profil (renvoie le profil à jour). */
  @ApiBearerAuth()
  @Delete('me/avatar')
  async removeAvatar(@CurrentUser() user: AuthUser) {
    await this.avatar.remove(user.id);
    return this.auth.me(user.id);
  }

  // ── Suppression du compte ───────────────────

  /**
   * Suppression, étape 1 : vérifie que le compte peut être supprimé et envoie un code par SMS
   * (`method: "code"`), ou demande le mot de passe pour un compte sans numéro (`method: "password"`).
   * 409 `code: "SOLE_ORG_ADMIN"` (avec `organizations`) si l'utilisateur est le seul administrateur
   * d'une organisation : il doit d'abord en nommer un autre.
   */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('me/deletion/request')
  @HttpCode(200)
  requestDeletion(@CurrentUser() user: AuthUser) {
    return this.deletion.request(user.id);
  }

  /**
   * Suppression, étape 2 : `{ code | password, reason?, immediate? }`.
   * Par défaut programmée dans 30 jours (`status: "scheduled"`, toutes les sessions fermées,
   * se reconnecter annule) ; `immediate: true` anonymise tout de suite (`status: "deleted"`).
   */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Delete('me')
  @HttpCode(200)
  deleteMe(@CurrentUser() user: AuthUser, @Body() dto: DeleteAccountDto) {
    return this.deletion.confirm(user.id, dto);
  }

  /** Annuler une suppression programmée (depuis une session encore ouverte). */
  @ApiBearerAuth()
  @Post('me/deletion/cancel')
  @HttpCode(200)
  async cancelDeletion(@CurrentUser() user: AuthUser) {
    await this.deletion.cancel(user.id, 'cancel');
    return this.auth.me(user.id);
  }

  // ── Récupération du compte (numéro perdu) ───

  /** Recevoir un code par e-mail (réponse identique que l'adresse soit connue ou non). */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  @Post('recovery/request')
  @HttpCode(200)
  requestRecovery(@Body() dto: RecoveryRequestDto) {
    return this.recovery.request(dto);
  }

  /** Vérifier le code reçu par e-mail avant de saisir le nouveau numéro (ne le consomme pas). */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 900_000 } })
  @Post('recovery/check')
  @HttpCode(200)
  checkRecovery(@Body() dto: RecoveryCheckDto) {
    return this.recovery.check(dto);
  }

  /**
   * Remplacer le numéro : code e-mail + code SMS reçu sur le nouveau numéro
   * (demandé avec POST /auth/otp/request). Ouvre une session ; les autres sont fermées.
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 900_000 } })
  @Post('recovery/verify')
  @HttpCode(200)
  verifyRecovery(@Body() dto: RecoveryVerifyDto) {
    return this.recovery.verify(dto);
  }
}
