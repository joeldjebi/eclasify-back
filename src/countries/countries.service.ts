import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { AppLanguage } from '../common/i18n/language';
import { localizeName } from '../common/i18n/reference-data';
import { PaymentProvider, Prisma } from '../generated/prisma/client';
import { PspAdminService } from '../payments/providers/psp-admin.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCountryDto } from './dto/create-country.dto';
import { CreatePaymentMethodDto } from './dto/create-payment-method.dto';
import { UpdateCountryDto } from './dto/update-country.dto';
import { UpdatePaymentMethodDto } from './dto/update-payment-method.dto';

// Champs exposés publiquement (app mobile, back-office)
const publicCountrySelect = {
  iso2: true,
  name: true,
  nameEn: true,
  phoneCode: true,
  phoneLength: true,
  currencyCode: true,
  currencySymbol: true,
  currencyDecimals: true,
  timezone: true,
  defaultLocale: true,
  flag: true,
  helpLines: true,
  suggestedAmounts: true,
  minAmount: true,
  maxAmount: true,
  commissionRate: true, // obsolète (historique)
  seedServiceFeeRate: true,
  shopServiceFeeRate: true,
  ticketServiceFeeRate: true,
  withdrawalFeeRate: true,
  providerFeesPaidBy: true,
  paymentProvider: true,
  cardSeedServiceFeeRate: true,
  cardShopServiceFeeRate: true,
  cardTicketServiceFeeRate: true,
  offeringServiceFeeRate: true,
  cardOfferingServiceFeeRate: true,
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
    private readonly psp?: PspAdminService,
  ) {}

  // ── Public ──────────────────────────────────

  /** `name` dans la langue de la requête (français si la traduction manque). */
  async listActive(lang: AppLanguage = 'fr') {
    const rows = await this.prisma.country.findMany({
      where: { isActive: true },
      select: publicCountrySelect,
      orderBy: { name: 'asc' },
    });
    return rows
      .map((c) => localizeName(c, lang))
      .sort((a, b) => a.name.localeCompare(b.name, lang));
  }

  async findActive(iso2: string, lang: AppLanguage = 'fr') {
    const country = await this.prisma.country.findFirst({
      where: { iso2: iso2.toUpperCase(), isActive: true },
      select: publicCountrySelect,
    });
    if (!country) throw new NotFoundException('Pays indisponible.');
    return localizeName(country, lang);
  }

  // ── Super Admin ─────────────────────────────

  /** undefined : inchangé ; null ou vide : effacé ; sinon la liste nettoyée. */
  private helpLinesData(
    lines: CreateCountryDto['helpLines'],
  ): Prisma.InputJsonValue | typeof Prisma.DbNull | undefined {
    if (lines === undefined) return undefined;
    if (!lines || lines.length === 0) return Prisma.DbNull;
    return lines.map((l) => ({
      label: l.label.trim(),
      ...(l.labelEn?.trim() ? { labelEn: l.labelEn.trim() } : {}),
      phone: l.phone.trim(),
    }));
  }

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
    if (dto.paymentProvider === PaymentProvider.FINEOPAY_PSP) {
      this.psp?.assertCanActivate();
    }
    const country = await this.prisma.country.create({
      data: {
        ...dto,
        nameEn: dto.nameEn?.trim() || null,
        helpLines: this.helpLinesData(dto.helpLines),
      },
    });
    await this.audit.log({
      actorId,
      action: 'country.create',
      entityType: 'country',
      entityId: country.id,
      data: JSON.parse(JSON.stringify(dto)) as Prisma.InputJsonValue,
    });
    return country;
  }

  async update(id: string, dto: UpdateCountryDto, actorId: string) {
    const current = await this.prisma.country.findUniqueOrThrow({
      where: { id },
    });
    // Bascule vers FineoPay PSP : refusée sans clé (nouveaux paiements seulement ; les en-cours ne changent pas)
    if (
      dto.paymentProvider === PaymentProvider.FINEOPAY_PSP &&
      current.paymentProvider !== PaymentProvider.FINEOPAY_PSP
    ) {
      this.psp?.assertCanActivate();
    }
    this.checkRules({
      timezone: dto.timezone ?? current.timezone,
      minAmount: dto.minAmount ?? current.minAmount.toNumber(),
      maxAmount: dto.maxAmount ?? current.maxAmount.toNumber(),
      suggestedAmounts:
        dto.suggestedAmounts ?? current.suggestedAmounts.map((a) => Number(a)),
    });
    const country = await this.prisma.country.update({
      where: { id },
      data: {
        ...dto,
        nameEn:
          dto.nameEn === undefined ? undefined : dto.nameEn?.trim() || null,
        helpLines: this.helpLinesData(dto.helpLines),
      },
    });
    await this.audit.log({
      actorId,
      action: 'country.update',
      entityType: 'country',
      entityId: id,
      data: JSON.parse(JSON.stringify(dto)) as Prisma.InputJsonValue,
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
      data: JSON.parse(JSON.stringify(dto)) as Prisma.InputJsonValue,
    });
    return method;
  }

  private checkRules(values: {
    timezone?: string;
    minAmount?: number;
    maxAmount?: number;
    suggestedAmounts?: number[];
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
    // Un montant suggéré hors des limites serait proposé puis refusé au paiement
    const { minAmount: min, maxAmount: max } = values;
    const outside = (values.suggestedAmounts ?? []).filter(
      (a) => (min !== undefined && a < min) || (max !== undefined && a > max),
    );
    if (outside.length) {
      throw new BadRequestException(
        `Montants suggérés hors limites (${outside.join(', ')}) : ils doivent être compris entre le minimum et le maximum.`,
      );
    }
  }
}
