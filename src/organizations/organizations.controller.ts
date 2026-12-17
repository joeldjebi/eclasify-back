import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { ActivityService } from './activity.service';
import { BranchesService } from './branches.service';
import { AuditLogsQueryDto } from './dto/audit-logs-query.dto';
import { AddMemberDto } from './dto/add-member.dto';
import { CreateBranchDto } from './dto/create-branch.dto';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { UpdateBranchDto } from './dto/update-branch.dto';
import { UpdateServiceFeeSettingsDto } from './dto/service-fee-settings.dto';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import { MembersService } from './members.service';
import { OrganizationsService } from './organizations.service';

/** Back-office : organisations, branches et équipes. */
@ApiTags('Organisations et branches')
@ApiBearerAuth()
@Controller()
export class OrganizationsController {
  constructor(
    private readonly organizations: OrganizationsService,
    private readonly branches: BranchesService,
    private readonly members: MembersService,
    private readonly activity: ActivityService,
  ) {}

  // ── Organisations ───────────────────────────

  /** Inscrire un ministère : crée l'organisation et son église mère ; le créateur en devient administrateur. */
  @Post('organizations')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateOrganizationDto) {
    return this.organizations.create(user.id, dto);
  }

  /** Organisations où j'ai un rôle, avec mes rôles. */
  @Get('organizations/mine')
  listMine(@CurrentUser() user: AuthUser) {
    return this.organizations.listMine(user.id);
  }

  @Get('organizations/:orgId')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.organizations.findOne(user.id, orgId);
  }

  /** Modifier l'organisation (administrateur de l'organisation). */
  @Patch('organizations/:orgId')
  update(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: UpdateOrganizationDto,
  ) {
    return this.organizations.update(user.id, orgId, dto);
  }

  /** Frais de service : qui les paie (semences, boutique, billets) et taux du pays (ORG_ADMIN). */
  @Get('organizations/:orgId/service-fees')
  getServiceFees(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.organizations.getServiceFeeSettings(user.id, orgId);
  }

  /** Choisir qui paie les frais : `seedFeeBearer`, `shopFeeBearer`, `ticketFeeBearer` = PAYER | ORGANIZATION (ORG_ADMIN). */
  @Patch('organizations/:orgId/service-fees')
  updateServiceFees(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: UpdateServiceFeeSettingsDto,
  ) {
    return this.organizations.updateServiceFeeSettings(user.id, orgId, dto);
  }

  /**
   * Journal d'activité (lecture seule, administrateur de l'organisation), du plus récent au plus ancien.
   * Filtres : entityType, action (préfixe, ex : « teaching »), actorId ; paginé (page, limit).
   */
  @Get('organizations/:orgId/audit-logs')
  listAuditLogs(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query() query: AuditLogsQueryDto,
  ) {
    return this.activity.list(user.id, orgId, query);
  }

  // ── Branches ────────────────────────────────

  /** Branches auxquelles j'ai accès (liste à plat ; parentId donne l'arbre). */
  @Get('organizations/:orgId/branches')
  listBranches(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
  ) {
    return this.branches.list(user.id, orgId);
  }

  /** Créer une branche (administrateur de l'organisation). */
  @Post('organizations/:orgId/branches')
  createBranch(
    @CurrentUser() user: AuthUser,
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: CreateBranchDto,
  ) {
    return this.branches.create(user.id, orgId, dto);
  }

  @Get('branches/:branchId')
  findBranch(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
  ) {
    return this.branches.findOne(user.id, branchId);
  }

  /** Modifier, déplacer, désactiver ou réactiver une branche (administrateur de l'organisation). */
  @Patch('branches/:branchId')
  updateBranch(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: UpdateBranchDto,
  ) {
    return this.branches.update(user.id, branchId, dto);
  }

  // ── Équipe d'une branche ────────────────────

  @Get('branches/:branchId/members')
  listMembers(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
  ) {
    return this.members.list(user.id, branchId);
  }

  /** Ajouter un membre par son numéro ; son compte est créé s'il n'existe pas. */
  @Post('branches/:branchId/members')
  addMember(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: AddMemberDto,
  ) {
    return this.members.add(user.id, branchId, dto);
  }

  @Delete('branches/:branchId/members/:roleId')
  @HttpCode(204)
  async removeMember(
    @CurrentUser() user: AuthUser,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('roleId', ParseUUIDPipe) roleId: string,
  ) {
    await this.members.remove(user.id, branchId, roleId);
  }
}
