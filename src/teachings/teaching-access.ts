import { BranchRoleType } from '../generated/prisma/client';

export const MANAGER_ROLES: BranchRoleType[] = [
  BranchRoleType.ORG_ADMIN,
  BranchRoleType.BRANCH_ADMIN,
];

export const isManager = (roles: BranchRoleType[]) =>
  roles.some((r) => MANAGER_ROLES.includes(r));
