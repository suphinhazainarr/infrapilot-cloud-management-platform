import { DatabaseConfigurationError } from "../../database/database.client.js";
import { Prisma } from "../../generated/prisma/client.js";

export type UserLookup = (subject: string) => Promise<{ id: string; status: string } | null>;

export class UserStoreUnavailable extends Error {}

// Keep validation and programming errors distinct from database outages.
const unavailableCodes = new Set([
  "P1000", "P1001", "P1002", "P1003", "P1008", "P1010", "P1011", "P1017",
  "P2021", "P2022", "P2024", "P2037",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "28P01", "42501", "53300", "57014",
  "57P01", "57P02", "57P03",
]);

function isUnavailable(error: unknown) {
  if (error instanceof DatabaseConfigurationError ||
      error instanceof Prisma.PrismaClientInitializationError) return true;
  if (!(error instanceof Error)) return false;
  // pg can reject pool waits and client-side timeouts without a SQLSTATE.
  if (error.message === "Query read timeout" || error.message === "timeout exceeded when trying to connect" ||
      error.message === "Connection terminated due to connection timeout") return true;
  if (!("code" in error) || typeof error.code !== "string") return false;
  if (unavailableCodes.has(error.code)) return true;
  // Prisma's generic database error wraps the original PostgreSQL code.
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2039") return false;
  const driver = error.meta?.driverAdapterError;
  const cause = driver instanceof Error ? driver.cause : undefined;
  return !!cause && typeof cause === "object" && "originalCode" in cause &&
    typeof cause.originalCode === "string" && unavailableCodes.has(cause.originalCode);
}

type ProfileReader = {
  user: {
    findUnique(query: {
      where: { cognitoSub: string };
      select: { id: true; status: true };
    }): ReturnType<UserLookup>;
  };
};

export function createUserLookup(getClient: () => ProfileReader): UserLookup {
  return async (cognitoSub) => {
    try {
      return await getClient().user.findUnique({
        where: { cognitoSub },
        select: { id: true, status: true },
      });
    } catch (error) {
      if (isUnavailable(error)) throw new UserStoreUnavailable();
      throw error;
    }
  };
}
