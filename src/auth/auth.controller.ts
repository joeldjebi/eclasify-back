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
import { Public } from '../common/decorators/public.decorator';
import { MEDIA_RULES } from '../media/media-rules';
import { AuthService } from './auth.service';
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
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly profile: ProfileService,
    private readonly avatar: AvatarService,
  ) {}

  /** App mobile : demander un code OTP par SMS. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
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

  /** Modifier prénom, nom, e-mail, titre de prédicateur (preacherTitle) ou bio. */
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

  /** Changer de numéro, étape 1 : recevoir un code sur le nouveau numéro. */
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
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
}
