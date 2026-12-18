import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env, NodeEnv } from '../../config/env.validation';
import {
  IntercessionEndReason,
  IntercessionStatus,
  Prisma,
  VerificationStatus,
} from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { IntercessionNotifier } from './intercession-notifier';
import {
  dueSlots,
  REMINDER_GRACE_MS,
  REMINDER_INTERVAL_MS,
} from './intercession-rules';

/**
 * Rappels des intercesseurs. @nestjs/schedule n'est pas installé : tâche setInterval toutes les
 * 5 minutes (désactivée en test, comme la conservation des prières). Idempotente : chaque créneau
 * est « réservé » par une ligne à clé unique (engagement, jour, heure) avant l'envoi : ni un
 * redémarrage, ni plusieurs instances n'envoient deux fois le même rappel.
 */
@Injectable()
export class IntercessionReminderService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(IntercessionReminderService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly notifier: IntercessionNotifier,
  ) {}

  onApplicationBootstrap() {
    if (this.config.get('NODE_ENV', { infer: true }) === NodeEnv.Test) return;
    this.timer = setInterval(() => void this.run(), REMINDER_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async run() {
    try {
      const r = await this.tick();
      if (r.reminders > 0 || r.completed > 0) {
        this.logger.log(
          `${r.reminders} rappel(s) envoyé(s), ${r.completed} engagement(s) terminé(s).`,
        );
      }
    } catch (error) {
      this.logger.warn(`Rappels d’intercession reportés : ${String(error)}`);
    }
  }

  /** Un passage complet : rappels puis fin des engagements échus. */
  async tick(now = new Date()) {
    const reminders = await this.sendDueReminders(now);
    const completed = await this.completeExpired(now);
    return { reminders, completed };
  }

  /** Envoie un push par créneau dû et pas encore rappelé ; renvoie le nombre de rappels envoyés. */
  async sendDueReminders(now = new Date()): Promise<number> {
    const rows = await this.prisma.intercessorCommitment.findMany({
      where: {
        status: IntercessionStatus.ACTIVE,
        startsAt: { lt: now },
        endsAt: { gt: new Date(now.getTime() - REMINDER_GRACE_MS) },
        intercessor: { status: VerificationStatus.VERIFIED },
        request: { status: { in: ['RECEIVED', 'PRAYED'] } },
      },
      select: {
        id: true,
        startsAt: true,
        endsAt: true,
        times: true,
        intercessor: {
          select: { userId: true, country: { select: { timezone: true } } },
        },
        checkIns: {
          where: {
            createdAt: { gte: new Date(now.getTime() - 3 * 86_400_000) },
          },
          select: { localDate: true, time: true },
        },
      },
    });
    let sent = 0;
    for (const c of rows) {
      const tz = c.intercessor.country.timezone;
      const checked = new Set(
        c.checkIns.map((k) => `${k.localDate}|${k.time}`),
      );
      for (const slot of dueSlots(c, tz, now)) {
        // Créneau déjà pointé : inutile de rappeler
        if (checked.has(`${slot.localDate}|${slot.time}`)) continue;
        try {
          await this.prisma.intercessorReminder.create({
            data: {
              commitmentId: c.id,
              localDate: slot.localDate,
              time: slot.time,
            },
          });
        } catch (error) {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
          ) {
            continue; // déjà envoyé
          }
          throw error;
        }
        await this.notifier.reminder(c.intercessor.userId, c.id);
        sent += 1;
      }
    }
    return sent;
  }

  /** Les engagements dont la période est écoulée passent COMPLETED ; renvoie leur nombre. */
  async completeExpired(now = new Date()): Promise<number> {
    const { count } = await this.prisma.intercessorCommitment.updateMany({
      where: { status: IntercessionStatus.ACTIVE, endsAt: { lte: now } },
      data: {
        status: IntercessionStatus.COMPLETED,
        endedAt: now,
        endReason: IntercessionEndReason.EXPIRED,
      },
    });
    // Anciennes lignes de rappels : inutiles au-delà de 3 jours
    await this.prisma.intercessorReminder.deleteMany({
      where: { sentAt: { lt: new Date(now.getTime() - 3 * 86_400_000) } },
    });
    return count;
  }
}
