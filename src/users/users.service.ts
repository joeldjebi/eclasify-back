import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { toE164 } from './phone';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Valide le pays (actif) et convertit le numéro au format international. */
  async resolvePhone(countryIso2: string, input: string) {
    const country = await this.prisma.country.findUnique({
      where: { iso2: countryIso2.toUpperCase() },
    });
    if (!country || !country.isActive) {
      throw new BadRequestException("Ce pays n'est pas disponible.");
    }
    const phone = toE164(input, country);
    if (!phone) {
      throw new BadRequestException(
        `Numéro invalide : ${country.phoneLength} chiffres attendus pour ${country.name}.`,
      );
    }
    return { country, phone };
  }

  /** Retrouve un utilisateur par son numéro, ou le crée. */
  async findOrCreateByPhone(
    countryIso2: string,
    input: string,
    profile: { firstName?: string; lastName?: string } = {},
  ) {
    const { country, phone } = await this.resolvePhone(countryIso2, input);
    return this.prisma.user.upsert({
      where: { phone },
      update: {},
      create: { phone, countryId: country.id, ...profile },
    });
  }
}
