import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Trace une action sensible (qui a fait quoi, sur quoi). */
  async log(params: {
    actorId?: string;
    action: string;
    entityType: string;
    entityId?: string;
    data?: Prisma.InputJsonValue;
  }) {
    await this.prisma.auditLog.create({ data: params });
  }
}
