import { Module } from '@nestjs/common';
import { AdminOrganizationsController } from './admin-organizations.controller';
import { AdminOrganizationsService } from './admin-organizations.service';
import { BranchesService } from './branches.service';
import { MembersService } from './members.service';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';

@Module({
  controllers: [OrganizationsController, AdminOrganizationsController],
  providers: [
    OrganizationsService,
    BranchesService,
    MembersService,
    AdminOrganizationsService,
  ],
})
export class OrganizationsModule {}
