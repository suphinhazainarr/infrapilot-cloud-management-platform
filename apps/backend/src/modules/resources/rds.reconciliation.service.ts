import type { readEnv } from "../../config/env.js";
import { createRdsObservationClients } from "../../integrations/aws/aws.clients.js";
import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import { describeRdsTarget } from "../../integrations/aws/rds/rds.service.js";
import type { RdsDiscoveryClients } from "../../integrations/aws/rds/rds.types.js";
import type { RdsReconciliationRepository } from "../audit/audit.reconciliation.repository.js";
import { validResourceId, validScope } from "./identity.js";
import { createObserver } from "./reconciliation.loop.js";

type OpenClients = (config: EnabledAwsConfig, signal: AbortSignal) =>
  Promise<RdsDiscoveryClients & { destroy(): void }>;

export function createRdsReconciliation(
  env: Pick<ReturnType<typeof readEnv>, "aws" | "nodeEnv" | "rdsReconciliationEnabled" | "rdsObservationMs">,
  repository: RdsReconciliationRepository,
  open: OpenClients = createRdsObservationClients,
  now = () => performance.now(),
) {
  const config = env.aws;
  if (env.rdsReconciliationEnabled !== true || env.nodeEnv !== "development" || !config.enabled ||
      !validScope(config) || config.profile !== "infrapilot-dev") return;

  return createObserver("RDS", config, repository, open, now, env.rdsObservationMs,
    row => validResourceId("RDS", row.dbiResourceId) && (row.action === "RDS_START" || row.action === "RDS_STOP" ||
      (row.action === "RDS_REBOOT" && (row.rebootObserved === true || row.ageMs >= env.rdsObservationMs))),
    async (row, readers, signal) => {
      const db = await describeRdsTarget(config, readers, { dbiResourceId: row.dbiResourceId }, signal);
      const desired = row.action === "RDS_STOP" ? "stopped" : "available";
      if (db?.status === desired) return desired;
    });
}
