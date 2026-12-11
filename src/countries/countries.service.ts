import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCountryDto } from './dto/create-country.dto';
import { CreatePaymentMethodDto } from './dto/create-payment-method.dto';
import { UpdateCountryDto } from './dto/update-country.dto';
import { UpdatePaymentMethodDto } from './dto/update-payment-method.dto';

// Champs exposés publiquement (app mobile, back-office)
const publicCountrySelect = {
  iso2: true,
  name: true,
  phoneCode: true,
  phoneLength: true,
  currencyCode: true,
  currencySymbol: true,
  currencyDecimals: true,
  timezone: true,
  defaultLocale: true,
  flag: true,
  suggestedAmounts: true,
  minAmount: true,
  maxAmount: true,
  commissionRate: true,
  paymentMethods: {
    where: { isActive: true },
    select: { code: true, name: true, type: true },
    orderBy: { name: 'asc' },
  },
} satisfies Prisma.CountrySelect;

@Injectable()
export class CountriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ── Public ──────────────────────────────────

  listActive() {
    return this.prisma.country.findMany({
      where: { isActive: true },
      select: publicCountrySelect,
      orderBy: { name: 'asc' },
    });
  }

  async findActive(iso2: string) {
    const country = await this.prisma.country.findFirst({
      where: { iso2: iso2.toUpperCase(), isActive: true },
      select: publicCountrySelect,
    });
    if (!country) throw new NotFoundException('Pays indisponible.');
    return country;
  }

  // ── Super Admin ─────────────────────────────

  listAll() {
    return this.prisma.country.findMany({
      include: { paymentMethods: { orderBy: { name: 'asc' } } },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
  }

  findOne(id: string) {
    return this.prisma.country.findUniqueOrThrow({
      where: { id },
      include: { paymentMethods: { orderBy: { name: 'asc' } } },
    });
  }

  async create(dto: CreateCountryDto, actorId: string) {
    this.checkRules(dto);
    const country = await this.prisma.country.create({ data: dto });
    await this.audit.log({
      actorId,
      action: 'country.create',
      entityType: 'country',
      entityId: country.id,
      data: { ...dto },
    });
    return country;
  }

  async update(id: string, dto: UpdateCountryDto, actorId: string) {
    const current = await this.prisma.country.findUniqueOrThrow({
      where: { id },
    });
    this.checkRules({
      timezone: dto.timezone ?? current.timezone,
      minAmount: dto.minAmount ?? current.minAmount.toNumber(),
      maxAmount: dto.maxAmount ?? current.maxAmount.toNumber(),
    });
    const country = await this.prisma.country.update({
      where: { id },
      data: dto,
    });
    await this.audit.log({
      actorId,
      action: 'country.update',
      entityType: 'country',
      entityId: id,
      data: { ...dto },
    });
    return country;
  }

  async addPaymentMethod(
    countryId: string,
    dto: CreatePaymentMethodDto,
    actorId: string,
  ) {
    await this.prisma.country.findUniqueOrThrow({ where: { id: countryId } });
    const method = await this.prisma.countryPaymentMethod.create({
      data: { ...dto, countryId },
    });
    await this.audit.log({
      actorId,
      action: 'payment_method.create',
      entityType: 'country_payment_method',
      entityId: method.id,
      data: { countryId, ...dto },
    });
    return method;
  }

  async updatePaymentMethod(
    countryId: string,
    id: string,
    dto: UpdatePaymentMethodDto,
    actorId: string,
  ) {
    const method = await this.prisma.countryPaymentMethod.update({
      where: { id, countryId },
      data: dto,
    });
    await this.audit.log({
      actorId,
      action: 'payment_method.update',
      entityType: 'country_payment_method',
      entityId: id,
      data: { ...dto },
    });
    return method;
  }

  private checkRules(values: {
    timezone?: string;
    minAmount?: number;
    maxAmount?: number;
  }) {
    if (
      values.timezone &&
      !Intl.supportedValuesOf('timeZone').includes(values.timezone)
    ) {
      throw new BadRequestException(
        `Fuseau horaire inconnu : ${values.timezone}`,
      );
    }
    if (
      values.minAmount !== undefined &&
      values.maxAmount !== undefined &&
      values.minAmount >= values.maxAmount
    ) {
      throw new BadRequestException(
        'Le montant minimum doit être inférieur au montant maximum.',
      );
    }
  }
}
