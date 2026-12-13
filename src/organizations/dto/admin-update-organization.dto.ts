import { AcronymField } from './acronym';

/** Corrections du Super Admin sur un ministère. */
export class AdminUpdateOrganizationDto {
  /** Sigle du ministère (ex : MPV) ; `null` ou "" le retire. */
  @AcronymField()
  acronym?: string | null;
}
