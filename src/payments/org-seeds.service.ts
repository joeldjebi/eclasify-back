import { ForbiddenException, Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { AuthUser } from '../common/decorators/current-user.decorator';
import {
  BranchRoleType,
  PaymentStatus,
  PaymentType,
  Prisma,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { searchWords } from '../common/dto/sort-query';
import { OrgSeedHistoryQueryDto } from './dto/withdrawals.dto';
import { OrgSeedListQueryDto } from './dto/seeds.dto';
import { periodFilter } from './withdrawal-rules';

const FINANCE_ROLES: BranchRoleType[] = [
  BranchRoleType.ORG_ADMIN,
  BranchRoleType.BRANCH_ADMIN,
  BranchRoleType.TREASURER,
];

/** Côté église : semences reçues et totaux (administrateurs et trésoriers, sur leurs branches). */
@Injectable()
export class OrgSeedsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  /**
   * Branches sur lesquelles l'utilisateur a les droits finance : toutes celles du ministère pour
   * un administrateur du ministère, sinon ses branches et leurs descendantes.
   */
  async branchIds(user: AuthUser, organizationId: string) {
    const isOrgAdmin =
      !user.isSuperAdmin &&
      (await this.prisma.branchRole.count({
        where: {
          userId: user.id,
          role: BranchRoleType.ORG_ADMIN,
          branch: { organizationId },
        },
      })) > 0;
    if (user.isSuperAdmin || isOrgAdmin) {
      const all = await this.prisma.branch.findMany({
        where: { organizationId },
        select: { id: true },
      });
      return all.map((b) => b.id);
    }
    const roles = await this.prisma.branchRole.findMany({
      where: {
        userId: user.id,
        role: { in: FINANCE_ROLES },
        branch: { organizationId },
      },
      select: { branchId: true },
    });
    if (roles.length === 0) {
      throw new ForbiddenException(
        'Vous n’avez pas les droits sur les semences de cette église.',
      );
    }
    return this.access.descendantIds([
      ...new Set(roles.map((r) => r.branchId)),
    ]);
  }

  async summary(user: AuthUser, organizationId: string) {
    const branchIds = await this.branchIds(user, organizationId);
    const where = { branchId: { in: branchIds }, type: PaymentType.SEED };
    const [ok, pending, byCurrency] = await Promise.all([
      this.prisma.payment.aggregate({
        where: { ...where, status: PaymentStatus.SUCCEEDED },
        _count: true,
        _sum: { amount: true, commissionAmount: true, netAmount: true },
      }),
      this.prisma.payment.count({
        where: { ...where, status: PaymentStatus.PENDING },
      }),
      this.prisma.payment.findFirst({
        where: { ...where, status: PaymentStatus.SUCCEEDED },
        select: { currencyCode: true },
      }),
    ]);
    return {
      currencyCode: byCurrency?.currencyCode ?? null,
      count: ok._count,
      gross: Number(ok._sum.amount ?? 0),
      commission: Number(ok._sum.commissionAmount ?? 0),
      net: Number(ok._sum.netAmount ?? 0),
      pending,
    };
  }

  async list(user: AuthUser, organizationId: string, q: OrgSeedListQueryDto) {
    const branchIds = await this.branchIds(user, organizationId);
    const limit = q.limit ?? 20;
    const where: Prisma.PaymentWhereInput = {
      branchId: { in: branchIds },
      type: PaymentType.SEED,
      status: q.status ?? { not: PaymentStatus.INITIATED },
    };
    const rows = await this.prisma.payment.findMany({
      where,
      include: {
        branch: { select: { name: true } },
        teaching: { select: { title: true } },
        live: { select: { title: true } },
        payer: { select: { firstName: true, lastName: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    return {
      items: page.map((p) => ({
        id: p.id,
        reference: p.reference,
        receiptNumber: p.receiptNumber,
        status: p.status,
        amount: Number(p.amount),
        commission: Number(p.commissionAmount ?? 0),
        net: Number(p.netAmount ?? p.amount),
        currencyCode: p.currencyCode,
        message: p.message,
        createdAt: p.createdAt,
        paidAt: p.paidAt,
        branch: p.branch.name,
        target: p.teaching?.title ?? p.live?.title ?? null,
        // Prénom et initiale du nom seulement
        payer: p.payer
          ? [p.payer.firstName, p.payer.lastName?.slice(0, 1)]
              .filter(Boolean)
              .join(' ') || null
          : null,
      })),
      nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  /**
   * Historique paginé des semences réussies (console du ministère) : recherche (fidèle,
   * référence, enseignement), période sur la date de paiement, branche, tri et total.
   */
  async history(
    user: AuthUser,
    organizationId: string,
    q: OrgSeedHistoryQueryDto,
  ) {
    const allowed = await this.branchIds(user, organizationId);
    if (q.branchId && !allowed.includes(q.branchId)) {
      throw new ForbiddenException(
        'Vous n’avez pas les droits sur les semences de cette branche.',
      );
    }
    const paidAt = periodFilter(q.from, q.to);
    const where: Prisma.PaymentWhereInput = {
      branchId: q.branchId ? q.branchId : { in: allowed },
      type: PaymentType.SEED,
      status: PaymentStatus.SUCCEEDED,
      ...(paidAt ? { paidAt } : {}),
      AND: searchWords(q.q).map((w) => ({
        OR: [
          { reference: { contains: w, mode: 'insensitive' as const } },
          {
            payer: { firstName: { contains: w, mode: 'insensitive' as const } },
          },
          {
            payer: { lastName: { contains: w, mode: 'insensitive' as const } },
          },
          {
            teaching: { title: { contains: w, mode: 'insensitive' as const } },
          },
        ],
      })),
    };
    const order = q.order ?? 'desc';
    const sort = q.sort ?? 'createdAt';
    const orderBy: Prisma.PaymentOrderByWithRelationInput[] = [
      sort === 'amount'
        ? { amount: order }
        : sort === 'net'
          ? { netAmount: order }
          : { paidAt: order },
      { id: 'asc' },
    ];
    const [rows, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        include: {
          branch: { select: { name: true } },
          teaching: { select: { title: true } },
          live: { select: { title: true } },
          payer: { select: { firstName: true, lastName: true } },
        },
        orderBy,
        skip: (q.page - 1) * q.limit,
        take: q.limit,
      }),
      this.prisma.payment.count({ where }),
    ]);
    return {
      items: rows.map((p) => ({
        id: p.id,
        reference: p.reference,
        amount: Number(p.amount),
        commission: Number(p.commissionAmount ?? 0),
        net: Number(p.netAmount ?? p.amount),
        currencyCode: p.currencyCode,
        paidAt: p.paidAt ?? p.createdAt,
        branchId: p.branchId,
        branch: p.branch.name,
        target: p.teaching?.title ?? p.live?.title ?? null,
        payer: p.payer
          ? [p.payer.firstName, p.payer.lastName?.slice(0, 1)]
              .filter(Boolean)
              .join(' ') || null
          : null,
      })),
      total,
      page: q.page,
      limit: q.limit,
    };
  }
}
