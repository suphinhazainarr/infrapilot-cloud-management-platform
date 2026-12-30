import type { readEnv } from "../../config/env.js";
import { createLifecycleClients } from "../../integrations/aws/aws.clients.js";
import { ec2RebootVerificationReady } from "../../integrations/aws/ec2/reboot.js";
import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import {
  dispatchEc2, inspectTarget, type Ec2Action, type LifecycleClients,
} from "../../integrations/aws/ec2/ec2.lifecycle.js";
import { AuditError } from "../audit/audit.errors.js";
import { createAuditService } from "../audit/audit.service.js";
import type { AuditRepository } from "../audit/audit.repository.js";
import { executeOperation, type Result } from "./lifecycle.operation.js";
import type { ApplicationUser } from "../users/user.middleware.js";
import { validScope } from "./identity.js";

type Input = {
  actor: ApplicationUser;
  instanceId: string;
  action: Ec2Action;
  key: string;
  confirmed: true;
};

export function createEc2LifecycleService(
  env: Pick<ReturnType<typeof readEnv>, "aws" | "lifecycleEnabled" | "nodeEnv" | "reconciliationEnabled" | "ec2RebootApproved">,
  repository: AuditRepository,
  createClients: (config: EnabledAwsConfig) => Promise<LifecycleClients> = createLifecycleClients,
) {
  const config = env.aws;
  if (env.lifecycleEnabled !== true || env.reconciliationEnabled !== true || env.nodeEnv !== "development" || !config.enabled ||
      !validScope(config) || config.profile !== "infrapilot-dev") return undefined;
  const audit = createAuditService(config, repository);

  const rebootApproved = env.ec2RebootApproved === true && ec2RebootVerificationReady();
  const execute = async ({ actor, instanceId, action, key, confirmed }: Input): Promise<Result> => {
    if (action === "EC2_REBOOT" && !rebootApproved) throw new AuditError("INVALID_CONTEXT");
    if (confirmed !== true) throw new AuditError("INVALID_CONTEXT");
    const replay = await audit.checkEc2Request(actor, action, instanceId, key);
    if (replay) return { kind: "replay", operation: replay };

    const clients = await createClients(config);
    try {
      const resource = await inspectTarget(config, clients, instanceId, action);
      const context = { actor, resource, action };
      return await executeOperation(audit, context, key,
        async () => ({ actor, resource: await inspectTarget(config, clients, instanceId, action), action }),
        () => dispatchEc2(clients, action, instanceId));
    } finally {
      clients.destroy();
    }
  };
  return Object.assign(execute, { rebootApproved });
}

export type Ec2LifecycleService = ReturnType<typeof createEc2LifecycleService>;
