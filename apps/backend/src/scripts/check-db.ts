import { createDatabase } from "../database/database.client.js";
import { readDatabaseConfig, type DatabaseConfig } from "../database/database.config.js";

type CheckDatabase = {
  getClient(): { $queryRaw(query: TemplateStringsArray): Promise<unknown> };
  disconnect(): Promise<void>;
};

export async function runDatabaseCheck(
  source: NodeJS.ProcessEnv,
  create: (config: NonNullable<DatabaseConfig>) => CheckDatabase,
  write: (line: string) => void,
): Promise<number> {
  const config = readDatabaseConfig(source);
  if (!config) {
    write("Database configuration: missing or invalid. Check the local DATABASE_URL.");
    return 2;
  }

  write("Database configuration: valid");
  try {
    const database = create(config);
    try {
      const result = await database.getClient().$queryRaw`SELECT 1 AS ok`;
      if (!Array.isArray(result) || result.length !== 1 || result[0]?.ok !== 1) {
        throw new Error("Unexpected database check result.");
      }
    } finally {
      await database.disconnect();
    }
    write("PostgreSQL connection: successful");
    write("Database query: successful");
    return 0;
  } catch {
    write("PostgreSQL check: failed");
    write("Verify the local database service and configuration.");
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runDatabaseCheck(process.env, createDatabase, console.log);
}
