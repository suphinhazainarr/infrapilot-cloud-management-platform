import { TargetUnavailable, IneligibleState, type DispatchOutcome } from "../lifecycle.js";
import {
  DescribeInstanceAttributeCommand, EC2ServiceException, RebootInstancesCommand,
  StartInstancesCommand, StopInstancesCommand, type EC2Client, type InstanceStateChange,
} from "@aws-sdk/client-ec2";
import { validResourceId } from "../../../modules/resources/identity.js";
import type { AuditAction } from "../../../generated/prisma/enums.js";
import type { EnabledAwsConfig } from "../aws.config.js";
import { withDiscoveryDeadline } from "../aws.discovery.js";
import type { IdentityClient } from "../aws.identity.js";
import { describeTarget } from "./ec2.service.js";
import { ec2RebootVerificationReady } from "./reboot.js";

export type Ec2Action = Extract<AuditAction, "EC2_START" | "EC2_STOP" | "EC2_REBOOT">;
export type LifecycleClients = {
  readonly sts: IdentityClient;
  readonly ec2: Pick<EC2Client, "send">;
  readonly mutation: Pick<EC2Client, "send">;
  destroy(): void;
};

export function inspectTarget(config: EnabledAwsConfig, clients: Pick<LifecycleClients, "sts" | "ec2">,
  id: string, action: Ec2Action, parent?: AbortSignal) {
  return withDiscoveryDeadline(async abortSignal => {
    let target;
    try {
      target = await describeTarget(config, clients, id, abortSignal);
    } catch (error) {
      if (error instanceof EC2ServiceException && error.name === "InvalidInstanceID.NotFound") {
        throw new TargetUnavailable();
      }
      throw error;
    }
    if (!target) throw new TargetUnavailable();
    const { instance, resource } = target;
    const starting = action === "EC2_START";
    const code = instance.State?.Code;
    if (instance.InstanceLifecycle !== undefined || instance.SpotInstanceRequestId ||
        instance.Operator?.Managed || instance.Operator?.Principal ||
        Object.hasOwn(resource.tags, "aws:autoscaling:groupName") ||
        instance.RootDeviceType !== "ebs" || resource.state !== (starting ? "stopped" : "running") ||
        code === undefined || !Number.isInteger(code) || code < 0 || code > 65535 ||
        (code & 0xff) !== (starting ? 80 : 16)) {
      throw new IneligibleState();
    }
    if (action === "EC2_STOP") {
      const attribute = await clients.ec2.send(new DescribeInstanceAttributeCommand({
        InstanceId: id, Attribute: "disableApiStop",
      }), { abortSignal });
      abortSignal.throwIfAborted();
      if (attribute.InstanceId !== id || typeof attribute.DisableApiStop?.Value !== "boolean") {
        throw new Error("Stop protection unavailable");
      }
      if (attribute.DisableApiStop.Value) throw new IneligibleState();
    }
    return resource;
  }, parent);
}

const rejections = new Set([
  "UnauthorizedOperation", "AuthFailure", "InvalidInstanceID.NotFound", "InvalidInstanceID.Malformed",
  "IncorrectInstanceState", "OperationNotPermitted", "UnsupportedOperation", "InvalidParameterValue",
]);

// The v3 reboot output only models metadata. Start and stop also return state changes.
export async function dispatchEc2(clients: LifecycleClients, action: Ec2Action, id: string): Promise<DispatchOutcome> {
  if (action === "EC2_REBOOT" && !ec2RebootVerificationReady()) throw new IneligibleState();
  if (!validResourceId("EC2", id)) throw new TargetUnavailable();
  const input = { InstanceIds: [id] };
  const options = { abortSignal: AbortSignal.timeout(12_000) };
  try {
    let metadata;
    let changes: InstanceStateChange[] | undefined;
    switch (action) {
      case "EC2_START": {
        const result = await clients.mutation.send(new StartInstancesCommand(input), options);
        metadata = result.$metadata;
        changes = result.StartingInstances;
        break;
      }
      case "EC2_STOP": {
        const result = await clients.mutation.send(new StopInstancesCommand(input), options);
        metadata = result.$metadata;
        changes = result.StoppingInstances;
        break;
      }
      case "EC2_REBOOT":
        metadata = (await clients.mutation.send(new RebootInstancesCommand(input), options)).$metadata;
        break;
      default: return { kind: "unknown" };
    }
    if (options.abortSignal.aborted || metadata.httpStatusCode !== 200 || metadata.attempts !== 1 ||
        typeof metadata.requestId !== "string" || !metadata.requestId.trim()) return { kind: "unknown" };
    if (action !== "EC2_REBOOT") {
      const starting = action === "EC2_START";
      if (changes?.length !== 1 || changes[0].InstanceId !== id ||
          changes[0].PreviousState?.Name !== (starting ? "stopped" : "running") ||
          changes[0].CurrentState?.Name !== (starting ? "pending" : "stopping")) return { kind: "unknown" };
    }
    return { kind: "accepted", requestId: metadata.requestId };
  } catch (error) {
    if (!options.abortSignal.aborted && error instanceof EC2ServiceException && rejections.has(error.name) &&
        error.$fault === "client" && [400, 403].includes(error.$metadata.httpStatusCode ?? 0) &&
        error.$metadata.attempts === 1 && error.$metadata.requestId) return { kind: "rejected" };
    return { kind: "unknown" };
  }
}
