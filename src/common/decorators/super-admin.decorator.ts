import { SetMetadata } from '@nestjs/common';

export const IS_SUPER_ADMIN_KEY = 'isSuperAdmin';

/** Route réservée au Super Admin. */
export const SuperAdmin = () => SetMetadata(IS_SUPER_ADMIN_KEY, true);
