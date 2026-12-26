import type { readEnv } from "../../config/env.js";
import { createObservationClients } from "../../integrations/aws/aws.clients.js";
import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import { createObserver } from "./reconciliation.loop.js";
import { describeTarget } from "../../integrations/aws/ec2/ec2.service.js";
import type { Ec2DiscoveryClients } from "../../integrations/aws/ec2/ec2.types.js";
import type { ReconciliationRepository } from "../audit/audit.reconciliation.repository.js";
import { validResourceId, validScope } from "./identity.js";

const windowMs = 600_000;

type OpenClients = (config: EnabledAwsConfig, signal: AbortSignal) =>
  Promise<Ec2DiscoveryClients & { destroy(): void }>;

export function createEc2Reconciliation(
  env: Pick<ReturnType<typeof readEnv>, "aws" | "nodeEnv" | "reconciliationEnabled">,
  repository: ReconciliationRepository,
  open: OpenClients = createObservationClients,
  now = () => performance.now(),
) {
  const config = env.aws;
  if (env.reconciliationEnabled !== true || env.nodeEnv !== "development" || !config.enabled ||
      !validScope(config) || config.profile !== "infrapilot-dev") return;

  return createObserver("EC2", config, repository, open, now, windowMs,
    row => validResourceId("EC2", row.instanceId) && (row.action === "EC2_START" || row.action === "EC2_STOP"),
    async (row, readers, signal) => {
      const target = await describeTarget(config, readers, row.instanceId, signal);
      const start = row.action === "EC2_START";
      const desired = start ? "running" : "stopped";
      const code = target?.instance.State?.Code;
      if (target?.resource.state === desired && code !== undefined &&
          Number.isInteger(code) && code >= 0 && code <= 65535 && (code & 0xff) === (start ? 16 : 80)) {
        return desired;
      }
    });
}
