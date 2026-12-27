import { createActivityService } from "./modules/activity/activity.service.js";
import { createActivityRepository } from "./modules/activity/activity.repository.js";
import { createOperationLookup } from "./modules/audit/operation.lookup.js";
import { createReconciliationRepository, createRdsReconciliationRepository } from "./modules/audit/audit.reconciliation.repository.js";
import { createRdsReconciliation } from "./modules/resources/rds.reconciliation.service.js";
import { createRdsLifecycleService } from "./modules/resources/rds.lifecycle.service.js";
import { createEc2Reconciliation } from "./modules/resources/ec2.reconciliation.service.js";
import { createAuditRepository } from "./modules/audit/audit.repository.js";
import { createEc2LifecycleService } from "./modules/resources/ec2.lifecycle.service.js";
import { createAssignmentLookup } from "./modules/resources/resource.repository.js";
import { createResourceService } from "./modules/resources/resource.service.js";
import { createCapabilities } from "./modules/resources/resource.capabilities.js";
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
const audit = createAuditRepository(database.getClient);
const rdsObserver = createRdsReconciliation(env, createRdsReconciliationRepository(database.getClient));
const reconciliation = createEc2Reconciliation(env, createReconciliationRepository(database.getClient, env.ec2RebootApproved));
// Construction is required for readiness. It does not establish continuing worker health.
const readiness = {
  ...env,
  reconciliationEnabled: env.reconciliationEnabled && !!reconciliation,
  rdsReconciliationEnabled: env.rdsReconciliationEnabled && !!rdsObserver,
};
const resources = createResourceService(env.aws, createAssignmentLookup(database.getClient, env.aws),
  undefined, createCapabilities(readiness, database.getClient));
const lifecycle = createEc2LifecycleService(readiness, audit);
const rds = createRdsLifecycleService(readiness, audit);
const server = createServer(createApp(env.auth, createUserLookup(database.getClient), resources, lifecycle, rds,
  createOperationLookup(database.getClient, process.env),
  createActivityService(createActivityRepository(database.getClient), process.env)));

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
