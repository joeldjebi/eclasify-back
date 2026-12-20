import { Module } from '@nestjs/common';
import { ServantChurchModule } from '../servants/servant-church.module';
import { ActivityService } from './activity.service';
import { AdminOrganizationsController } from './admin-organizations.controller';
import { AdminOrganizationsService } from './admin-organizations.service';
import { BranchesService } from './branches.service';
import { MembersService } from './members.service';
import {
  AdminOrganizationDocumentsController,
  OrganizationDocumentsController,
} from './organization-documents.controller';
import { OrganizationDocumentsService } from './organization-documents.service';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';

@Module({
  imports: [ServantChurchModule],
  controllers: [
    OrganizationsController,
    AdminOrganizationsController,
    OrganizationDocumentsController,
    AdminOrganizationDocumentsController,
  ],
  providers: [
    OrganizationsService,
    BranchesService,
    MembersService,
    AdminOrganizationsService,
    ActivityService,
    OrganizationDocumentsService,
  ],
})
export class OrganizationsModule {}
