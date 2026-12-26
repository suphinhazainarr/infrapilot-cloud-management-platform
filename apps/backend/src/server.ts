import { createReconciliationRepository, createRdsReconciliationRepository } from "./modules/audit/audit.reconciliation.repository.js";
import { createRdsReconciliation } from "./modules/resources/rds.reconciliation.service.js";
import { createRdsLifecycleService } from "./modules/resources/rds.lifecycle.service.js";
import { createEc2Reconciliation } from "./modules/resources/ec2.reconciliation.service.js";
import { createAuditRepository } from "./modules/audit/audit.repository.js";
import { createEc2LifecycleService } from "./modules/resources/ec2.lifecycle.service.js";
import { createAssignmentLookup } from "./modules/resources/resource.repository.js";
import { createResourceService } from "./modules/resources/resource.service.js";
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
const resources = createResourceService(env.aws, createAssignmentLookup(database.getClient, env.aws));
const audit = createAuditRepository(database.getClient);
const lifecycle = createEc2LifecycleService(env, audit);
const rds = createRdsLifecycleService(env, audit);
const rdsObserver = createRdsReconciliation(env, createRdsReconciliationRepository(database.getClient));
const reconciliation = createEc2Reconciliation(env, createReconciliationRepository(database.getClient));
const server = createServer(createApp(env.auth, createUserLookup(database.getClient), resources, lifecycle, rds));

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(`InfraPilot API server error on ${env.host}:${env.port}: ${error.code ?? error.message}`);
  process.exitCode = 1;
});

server.listen(env.port, env.host, () => {
  reconciliation?.start();
  rdsObserver?.start();
  const host = env.host.includes(":") ? `[${env.host}]` : env.host;
  console.log(`InfraPilot API listening at http://${host}:${env.port} (${env.nodeEnv})`);
});

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down InfraPilot API.`);
  const stopped = Promise.all([reconciliation?.stop(), rdsObserver?.stop()]);
  server.close(async (error) => {
    if (error) {
      console.error("Failed to close the HTTP server.", error.message);
      process.exitCode = 1;
    }
    resources.destroy();
    try {
      await stopped;
      await database.disconnect();
    } catch {
      console.error("Failed to disconnect from PostgreSQL.");
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
