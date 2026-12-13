import { Prisma } from '../generated/prisma/client';

/**
 * Condition SQL : l'utilisateur `userColumn` n'est PAS membre de l'équipe (un rôle de branche,
 * quel qu'il soit) de l'organisation `orgColumn`. Les J'aime, écoutes et partages de l'équipe
 * de l'église qui publie ne comptent pas dans les classements ni dans ses statistiques.
 * Un utilisateur anonyme (NULL) n'est jamais considéré comme membre.
 */
export function notStaffOf(
  userColumn: Prisma.Sql,
  orgColumn: Prisma.Sql,
): Prisma.Sql {
  return Prisma.sql`(${userColumn} IS NULL OR NOT EXISTS (
    SELECT 1 FROM branch_roles sbr
    JOIN branches sb ON sb.id = sbr.branch_id
    WHERE sbr.user_id = ${userColumn} AND sb.organization_id = ${orgColumn}
  ))`;
}
