import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import type { DatabaseConfig } from "./database.config.js";

export class DatabaseConfigurationError extends Error {}

// Create one of these per process. The adapter owns its pool and closes it on disconnect.
export function createDatabase(config: DatabaseConfig) {
  let client: PrismaClient | undefined;

  function getClient() {
    if (!config) throw new DatabaseConfigurationError("Local database configuration is missing or invalid.");
    if (!client) {
      const adapter = new PrismaPg({
        connectionString: config.url,
        max: 5,
        connectionTimeoutMillis: 5_000,
        idleTimeoutMillis: 30_000,
        statement_timeout: 8_000,
        query_timeout: 10_000,
      });
      client = new PrismaClient({ adapter, log: [], errorFormat: "minimal" });
    }
    return client;
  }

  async function disconnect() {
    const active = client;
    client = undefined;
    await active?.$disconnect();
  }

  return { getClient, disconnect };
}
