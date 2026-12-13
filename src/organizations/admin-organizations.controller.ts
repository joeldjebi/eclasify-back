import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import { AdminOrganizationsService } from './admin-organizations.service';
import { AdminOrganizationsQueryDto } from './dto/admin-organizations-query.dto';
import { AdminUpdateOrganizationDto } from './dto/admin-update-organization.dto';
import { SetVerificationDto } from './dto/set-verification.dto';

/** Super Admin : suivi et vérification des ministères. */
@ApiTags('Super Admin — Organisations')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/organizations')
export class AdminOrganizationsController {
  constructor(private readonly organizations: AdminOrganizationsService) {}

  /** Liste filtrable : statut (ex : PENDING), pays, recherche par nom. */
  @Get()
  list(@Query() query: AdminOrganizationsQueryDto) {
    return this.organizations.list(query);
  }

  /** Détail : branches, administrateurs, documents. */
  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.organizations.findOne(id);
  }

  /** Corriger un ministère : sigle. */
  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminUpdateOrganizationDto,
  ) {
    return this.organizations.update(user.id, id, dto);
  }

  /** Vérifier, refuser, suspendre ou remettre en attente (motif obligatoire pour refus et suspension). */
  @Patch(':id/verification')
  setVerification(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetVerificationDto,
  ) {
    return this.organizations.setVerification(user.id, id, dto);
  }
}
