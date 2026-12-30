import type { readEnv } from "../../config/env.js";
import { createRdsLifecycleClients } from "../../integrations/aws/aws.clients.js";
import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import { TargetUnavailable } from "../../integrations/aws/lifecycle.js";
import {
  dispatchRds, requireEligible, resolveDatabase, type RdsAction, type RdsLifecycleClients,
} from "../../integrations/aws/rds/rds.lifecycle.js";
import { validDbIdentifier } from "../../integrations/aws/rds/rds.mapper.js";
import { AuditError } from "../audit/audit.errors.js";
import type { AuditRepository } from "../audit/audit.repository.js";
import { createAuditService } from "../audit/audit.service.js";
import { validateActor, validateKey } from "../audit/audit.validation.js";
import type { ApplicationUser } from "../users/user.middleware.js";
import { validScope } from "./identity.js";
import { executeOperation, type Result } from "./lifecycle.operation.js";

type Input = {
  actor: ApplicationUser;
  dbInstanceIdentifier: string;
  action: RdsAction;
  key: string;
  confirmed: true;
};

export function createRdsLifecycleService(
  env: Pick<ReturnType<typeof readEnv>, "aws" | "lifecycleEnabled" | "nodeEnv" | "rdsReconciliationEnabled" | "rdsRebootApproved">,
  repository: AuditRepository,
  open: (config: EnabledAwsConfig) => Promise<RdsLifecycleClients> = createRdsLifecycleClients,
) {
  const config = env.aws;
  if (env.lifecycleEnabled !== true || env.rdsReconciliationEnabled !== true || env.nodeEnv !== "development" || !config.enabled ||
      !validScope(config) || config.profile !== "infrapilot-dev") return;
  const audit = createAuditService(config, repository);

  const rebootApproved = env.rdsRebootApproved === true;
  const execute = async ({ actor, dbInstanceIdentifier, action, key, confirmed }: Input): Promise<Result> => {
    validateActor(actor, action);
    validateKey(key);
    if (action === "RDS_REBOOT" && !rebootApproved) throw new AuditError("INVALID_CONTEXT");
    if (confirmed !== true || !validDbIdentifier(dbInstanceIdentifier)) throw new AuditError("INVALID_CONTEXT");
    const clients = await open(config);
    try {
      const resource = await resolveDatabase(config, clients, dbInstanceIdentifier);
      const context = { actor, resource, action };
      // Even a replay requires a fresh name resolution and assignment to this immutable ID.
      const replay = await audit.checkRdsRequest(context, key);
      if (replay) return { kind: "replay", operation: replay };
      requireEligible(resource, action);
      return await executeOperation(audit, context, key, async () => {
        const current = await resolveDatabase(config, clients, dbInstanceIdentifier);
        if (current.dbiResourceId !== resource.dbiResourceId) throw new TargetUnavailable();
        requireEligible(current, action);
        return { actor, resource: current, action };
      }, current => dispatchRds(clients, action, current.resource));
    } finally {
      clients.destroy();
    }
  };
  return Object.assign(execute, { rebootApproved });
}

export type RdsLifecycleService = ReturnType<typeof createRdsLifecycleService>;
