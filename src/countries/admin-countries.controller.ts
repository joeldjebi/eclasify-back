import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { SuperAdmin } from '../common/decorators/super-admin.decorator';
import { CitiesService } from './cities.service';
import { CountriesService } from './countries.service';
import { CreateCityDto, UpdateCityDto } from './dto/city.dto';
import { CreateCountryDto } from './dto/create-country.dto';
import { CreatePaymentMethodDto } from './dto/create-payment-method.dto';
import { UpdateCountryDto } from './dto/update-country.dto';
import { UpdatePaymentMethodDto } from './dto/update-payment-method.dto';

/** Gestion des pays par le Super Admin. */
@ApiTags('Super Admin — Pays')
@ApiBearerAuth()
@SuperAdmin()
@Controller('admin/countries')
export class AdminCountriesController {
  constructor(
    private readonly countries: CountriesService,
    private readonly cities: CitiesService,
  ) {}

  /** Tous les pays, actifs ou non. */
  @Get()
  list() {
    return this.countries.listAll();
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.countries.findOne(id);
  }

  @Post()
  create(@Body() dto: CreateCountryDto, @CurrentUser() user: AuthUser) {
    return this.countries.create(dto, user.id);
  }

  /** Modifier un pays ; isActive l'active ou le désactive. */
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCountryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.countries.update(id, dto, user.id);
  }

  @Post(':id/payment-methods')
  addPaymentMethod(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreatePaymentMethodDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.countries.addPaymentMethod(id, dto, user.id);
  }

  @Patch(':id/payment-methods/:methodId')
  updatePaymentMethod(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('methodId', ParseUUIDPipe) methodId: string,
    @Body() dto: UpdatePaymentMethodDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.countries.updatePaymentMethod(id, methodId, dto, user.id);
  }

  /** Villes d'un pays, actives ou non. */
  @Get(':id/cities')
  listCities(@Param('id', ParseUUIDPipe) id: string) {
    return this.cities.listAll(id);
  }

  @Post(':id/cities')
  addCity(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCityDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.cities.create(id, dto, user.id);
  }

  /** Renommer, réordonner, retirer (isActive: false) ou remettre une ville. */
  @Patch(':id/cities/:cityId')
  updateCity(
    @Param('cityId', ParseUUIDPipe) cityId: string,
    @Body() dto: UpdateCityDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.cities.update(cityId, dto, user.id);
  }

  @Delete(':id/cities/:cityId')
  removeCity(
    @Param('cityId', ParseUUIDPipe) cityId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.cities.remove(cityId, user.id);
  }
}
