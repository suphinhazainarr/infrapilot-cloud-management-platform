import type { PrismaClient } from "../../generated/prisma/client.js";
import { resolveAccess, type AccessRow } from "./permissions.js";

export type UserLookup = (subject: string) => Promise<ReturnType<typeof resolveAccess>>;

export class UserStoreUnavailable extends Error {}

export function createUserLookup(getClient: () => Pick<PrismaClient, "$queryRaw">): UserLookup {
  return async (cognitoSub) => {
    try {
      // One parameterized statement keeps status and all grants in one PostgreSQL snapshot.
      const rows = await getClient().$queryRaw<AccessRow[]>`
        SELECT u.id, u.status::text AS status, r.name, p.code
        FROM public.users u
        LEFT JOIN public.user_roles ur ON ur.user_id = u.id
        LEFT JOIN public.roles r ON r.id = ur.role_id
        LEFT JOIN public.role_permissions rp ON rp.role_id = r.id
        LEFT JOIN public.permissions p ON p.id = rp.permission_id
        WHERE u.cognito_sub = ${cognitoSub}
      `;
      return resolveAccess(rows);
    } catch {
      throw new UserStoreUnavailable();
    }
  };
}
