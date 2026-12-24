import { createServer } from "node:http";
import { readEnv } from "./config/env.js";
import { app } from "./app.js";

let env: ReturnType<typeof readEnv>;
try {
  env = readEnv(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid server configuration.");
  process.exit(1);
}

const server = createServer(app);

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
  server.close((error) => {
    if (error) {
      console.error("Failed to close the HTTP server.", error.message);
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
