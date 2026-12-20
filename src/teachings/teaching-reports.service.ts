import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { visibleTeaching } from './catalog.service';
import { ReportTeachingDto } from './dto/teaching-report.dto';

/** Signalement d'un enseignement par un fidèle ; le Super Admin le traite (filtre « Signalés »). */
@Injectable()
export class TeachingReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async report(userId: string, teachingId: string, dto: ReportTeachingDto) {
    const teaching = await this.prisma.teaching.findFirst({
      where: { AND: [visibleTeaching(), { id: teachingId }] },
      select: { id: true, preacherId: true },
    });
    if (!teaching) throw new NotFoundException('Enseignement introuvable.');
    if (teaching.preacherId === userId) {
      throw new BadRequestException(
        'Vous ne pouvez pas signaler votre propre enseignement.',
      );
    }
    try {
      await this.prisma.teachingReport.create({
        data: { teachingId, reporterId: userId, reason: dto.reason },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Vous avez déjà signalé cet enseignement.');
      }
      throw error;
    }
    await this.audit.log({
      actorId: userId,
      action: 'teaching.report',
      entityType: 'teaching',
      entityId: teachingId,
    });
    return { reported: true };
  }
}
