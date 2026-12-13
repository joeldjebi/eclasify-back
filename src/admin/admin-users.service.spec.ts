import { BadRequestException, ConflictException } from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { AdminUsersService } from './admin-users.service';

/**
 * Garde-fous de l'accès Super Admin : la règle « jamais le dernier Super Admin actif »
 * ne peut pas être atteinte par l'API (l'auteur est lui-même un Super Admin actif) ;
 * elle est donc vérifiée ici avec une base simulée.
 */
describe('AdminUsersService — garde-fous Super Admin', () => {
  const target = {
    id: 'cible',
    status: 'ACTIVE',
    isSuperAdmin: true,
    email: 'admin@test.local',
    passwordHash: 'hash',
  };
  const build = (activeSuperAdmins: number) => {
    const update = jest.fn();
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue(target),
        count: jest.fn().mockResolvedValue(activeSuperAdmins),
        update,
      },
      refreshToken: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    } as unknown as PrismaService;
    const audit = { log: jest.fn() } as unknown as AuditService;
    const service = new AdminUsersService(prisma, audit, {} as StorageService);
    return { service, update };
  };

  it('refuse de retirer le dernier Super Admin actif', async () => {
    const { service, update } = build(1);
    await expect(
      service.setSuperAdmin('auteur', 'cible', { value: false }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuse de suspendre le dernier Super Admin actif', async () => {
    const { service, update } = build(1);
    await expect(
      service.setStatus('auteur', 'cible', {
        status: 'SUSPENDED',
        reason: 'Test',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuse de retirer son propre accès', async () => {
    const { service } = build(3);
    await expect(
      service.setSuperAdmin('cible', 'cible', { value: false }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
