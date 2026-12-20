import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditService } from '../common/audit/audit.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCityDto, UpdateCityDto } from './dto/city.dto';

const order = [
  { sortOrder: 'asc' },
  { name: 'asc' },
] satisfies Prisma.CityOrderByWithRelationInput[];

/** Villes par pays : listes déroulantes « Ville » (app, site), gérées par le Super Admin. */
@Injectable()
export class CitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Villes actives d'un pays actif (code ISO à 2 lettres), dans l'ordre d'affichage. */
  async listActive(iso2: string) {
    const country = await this.prisma.country.findFirst({
      where: { iso2: iso2.toUpperCase(), isActive: true },
      select: { id: true },
    });
    if (!country) throw new NotFoundException('Pays introuvable.');
    return this.prisma.city.findMany({
      where: { countryId: country.id, isActive: true },
      select: { id: true, name: true },
      orderBy: order,
    });
  }

  /** Toutes les villes d'un pays, actives ou non (Super Admin). */
  async listAll(countryId: string) {
    await this.prisma.country.findUniqueOrThrow({ where: { id: countryId } });
    return this.prisma.city.findMany({
      where: { countryId },
      select: { id: true, name: true, sortOrder: true, isActive: true },
      orderBy: order,
    });
  }

  async create(countryId: string, dto: CreateCityDto, actorId: string) {
    await this.prisma.country.findUniqueOrThrow({ where: { id: countryId } });
    await this.assertFree(countryId, dto.name);
    const city = await this.prisma.city.create({
      data: { countryId, name: dto.name, sortOrder: dto.sortOrder ?? 100 },
      select: { id: true, name: true, sortOrder: true, isActive: true },
    });
    await this.audit.log({
      actorId,
      action: 'city.create',
      entityType: 'city',
      entityId: city.id,
      data: { countryId, name: city.name },
    });
    return city;
  }

  async update(id: string, dto: UpdateCityDto, actorId: string) {
    const current = await this.prisma.city.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Ville introuvable.');
    if (dto.name !== undefined && dto.name !== current.name) {
      await this.assertFree(current.countryId, dto.name, id);
    }
    const city = await this.prisma.city.update({
      where: { id },
      data: dto,
      select: { id: true, name: true, sortOrder: true, isActive: true },
    });
    await this.audit.log({
      actorId,
      action: 'city.update',
      entityType: 'city',
      entityId: id,
      data: JSON.parse(JSON.stringify(dto)) as Prisma.InputJsonValue,
    });
    return city;
  }

  /** Suppression définitive (les profils gardent le nom choisi). */
  async remove(id: string, actorId: string) {
    const current = await this.prisma.city.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Ville introuvable.');
    await this.prisma.city.delete({ where: { id } });
    await this.audit.log({
      actorId,
      action: 'city.delete',
      entityType: 'city',
      entityId: id,
      data: { name: current.name },
    });
    return { ok: true };
  }

  /** Une ville par nom dans un pays (sans tenir compte des majuscules). */
  private async assertFree(countryId: string, name: string, exceptId?: string) {
    const same = await this.prisma.city.findFirst({
      where: {
        countryId,
        name: { equals: name, mode: 'insensitive' },
        id: exceptId ? { not: exceptId } : undefined,
      },
      select: { id: true },
    });
    if (same) throw new ConflictException('Cette ville existe déjà.');
  }
}
