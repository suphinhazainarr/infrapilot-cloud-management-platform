import { isStandalone } from "./rds.mapper.js";
import {
  RDSServiceException, RebootDBInstanceCommand, StartDBInstanceCommand, StopDBInstanceCommand, type RDSClient,
} from "@aws-sdk/client-rds";
import type { EnabledAwsConfig } from "../aws.config.js";
import { withDiscoveryDeadline } from "../aws.discovery.js";
import { IneligibleState, TargetUnavailable, type DispatchOutcome } from "../lifecycle.js";
import { describeRdsTarget, isNamedRdsTarget } from "./rds.service.js";
import type { RdsDiscoveryClients, RdsInstanceDto } from "./rds.types.js";

export type RdsAction = "RDS_START" | "RDS_STOP" | "RDS_REBOOT";
export type RdsLifecycleClients = RdsDiscoveryClients & {
  readonly mutation: Pick<RDSClient, "send">;
  destroy(): void;
};

export async function resolveDatabase(config: EnabledAwsConfig, clients: RdsDiscoveryClients, identifier: string) {
  try {
    const db = await withDiscoveryDeadline(signal => describeRdsTarget(config, clients, { identifier }, signal));
    if (!db) throw new TargetUnavailable();
    return db;
  } catch (error) {
    if (error instanceof RDSServiceException && error.name === "DBInstanceNotFoundFault") throw new TargetUnavailable();
    throw error;
  }
}

export function requireEligible(db: RdsInstanceDto, action: RdsAction) {
  if (!isNamedRdsTarget(db) || db.status !== (action === "RDS_START" ? "stopped" : "available")) {
    throw new IneligibleState();
  }
}

const rejected = new Set([
  "AccessDenied", "AccessDeniedException", "InvalidDBInstanceStateFault", "InvalidDBInstanceState",
  "DBInstanceNotFoundFault", "InvalidParameterValue", "InvalidParameterCombination",
]);

export async function dispatchRds(clients: RdsLifecycleClients, action: RdsAction,
  db: RdsInstanceDto): Promise<DispatchOutcome> {
  requireEligible(db, action);
  const input = { DBInstanceIdentifier: db.dbInstanceIdentifier };
  const options = { abortSignal: AbortSignal.timeout(12_000) };
  try {
    let response;
    let expected;
    switch (action) {
      case "RDS_START":
        expected = "starting";
        response = await clients.mutation.send(new StartDBInstanceCommand(input), options);
        break;
      case "RDS_STOP":
        expected = "stopping";
        response = await clients.mutation.send(new StopDBInstanceCommand(input), options);
        break;
      case "RDS_REBOOT":
        expected = "rebooting";
        response = await clients.mutation.send(new RebootDBInstanceCommand(input), options);
        break;
      default: return { kind: "unknown" };
    }
    const { DBInstance: returned, $metadata: meta } = response;
    if (options.abortSignal.aborted || meta.httpStatusCode !== 200 || meta.attempts !== 1 ||
        typeof meta.requestId !== "string" || !meta.requestId.trim() ||
        returned?.DBInstanceIdentifier !== db.dbInstanceIdentifier || returned.DbiResourceId !== db.dbiResourceId ||
        returned.DBInstanceArn !== db.dbInstanceArn || returned.DBInstanceStatus !== expected ||
        (returned.Engine !== undefined && returned.Engine !== "postgres") || returned.MultiAZ === true) {
      return { kind: "unknown" };
    }
    // Only the response to this exact command can attribute the transition.
    // Never adopt a later, potentially unrelated maintenance reboot.
    if (action === "RDS_REBOOT") {
      if (returned.Engine !== "postgres" || returned.MultiAZ !== false || !isStandalone(returned)) {
        return { kind: "unknown" };
      }
      return { kind: "accepted", requestId: meta.requestId, transition: "rebooting" };
    }
    return { kind: "accepted", requestId: meta.requestId };
  } catch (error) {
    if (!options.abortSignal.aborted && error instanceof RDSServiceException && rejected.has(error.name) &&
        error.$fault === "client" && [400, 403, 404].includes(error.$metadata?.httpStatusCode ?? 0) &&
        error.$metadata.attempts === 1 && error.$metadata.requestId) return { kind: "rejected" };
    return { kind: "unknown" };
  }
}
