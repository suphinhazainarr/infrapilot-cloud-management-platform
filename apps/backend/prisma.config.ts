import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";
import { readMigrationConfig } from "./src/database/database.config.js";

// Keep migration credentials out of the API process. Generation needs no database.
const file = new URL("./.env.migrations", import.meta.url);
if (existsSync(file)) process.loadEnvFile(file);

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: readMigrationConfig(process.env),
});
