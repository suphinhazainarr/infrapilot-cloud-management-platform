import { createServer } from "node:http";
import { readEnv } from "./config/env.js";
import { createApp } from "./app.js";
import { createDatabase } from "./database/database.client.js";
import { createUserLookup } from "./modules/users/user.repository.js";

let env: ReturnType<typeof readEnv>;
try {
  env = readEnv(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid server configuration.");
  process.exit(1);
}

const database = createDatabase(env.database);
const server = createServer(createApp(env.auth, createUserLookup(database.getClient)));

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(`InfraPilot API server error on ${env.host}:${env.port}: ${error.code ?? error.message}`);
  process.exitCode = 1;
});

server.listen(env.port, env.host, () => {
  const host = env.host.includes(":") ? `[${env.host}]` : env.host;
  console.log(`InfraPilot API listening at http://${host}:${env.port} (${env.nodeEnv})`);
});

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down InfraPilot API.`);
  server.close(async (error) => {
    if (error) {
      console.error("Failed to close the HTTP server.", error.message);
      process.exitCode = 1;
    }
    try {
      await database.disconnect();
    } catch {
      console.error("Failed to disconnect from PostgreSQL.");
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
