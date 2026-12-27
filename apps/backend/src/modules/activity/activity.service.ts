import { isVerifiedProfile, type ApplicationUser } from "../users/user.middleware.js";
import { activityDto } from "./activity.dto.js";
import type { createActivityRepository } from "./activity.repository.js";
import { encodeCursor, type ActivityFilters } from "./activity.validation.js";

export function createActivityService(read: ReturnType<typeof createActivityRepository>, source: NodeJS.ProcessEnv) {
  const account = source.AWS_EXPECTED_ACCOUNT_ID;
  const region = source.AWS_REGION ?? "us-west-2";
  return async (user: ApplicationUser, filters: ActivityFilters) => {
    if (!isVerifiedProfile(user) || user.status !== "ACTIVE") return null;
    const all = user.roles.includes("ADMIN") && user.permissions.includes("activity:readall");
    const own = user.roles.some(role => role === "OPERATOR" || role === "VIEWER") &&
      user.permissions.includes("activity:readown");
    const ec2 = user.permissions.includes("ec2:read");
    const rds = user.permissions.includes("rds:read");
    if ((!all && !own) || (!ec2 && !rds)) return null;
    if (!account || !/^\d{12}$/.test(account) || region !== "us-west-2") throw Error("Invalid scope");
    const rows = await read({ userId: user.id, account, region, all, ec2, rds }, filters);
    const page = rows.slice(0, filters.limit);
    const items = page.map(row => {
      if ((!all && !row.own) || !(row.resourceType === "EC2" ? ec2 : rds)) throw Error("Invalid scope");
      return activityDto(row);
    });
    return { items, nextCursor: rows.length > filters.limit ? encodeCursor(page[page.length - 1]) : null };
  };
}
export type ActivityService = ReturnType<typeof createActivityService>;
