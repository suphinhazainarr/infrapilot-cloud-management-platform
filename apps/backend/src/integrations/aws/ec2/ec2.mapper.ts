import { validResourceId } from "../../../modules/resources/identity.js";
import type { Instance } from "@aws-sdk/client-ec2";
import { getEligibleTags } from "../aws.discovery.js";
import type { Ec2InstanceDto } from "./ec2.types.js";

export function mapEligibleInstance(instance: Instance, region: string, awsAccountId: string): Ec2InstanceDto | null {
  const { InstanceId, State, LaunchTime } = instance;
  if (!validResourceId("EC2", InstanceId)) return null;

  // Only the low byte of the EC2 state code is public. Terminated instances can linger in results.
  if (State?.Name === "terminated" || (State?.Code !== undefined && (State.Code & 0xff) === 48)) {
    return null;
  }

  const tags = getEligibleTags(instance.Tags);
  if (!tags) return null;

  return {
    awsAccountId,
    instanceId: InstanceId,
    name: tags.get("Name") ?? null,
    instanceType: instance.InstanceType ?? null,
    state: State?.Name ?? null,
    region,
    availabilityZone: instance.Placement?.AvailabilityZone ?? null,
    privateIpAddress: instance.PrivateIpAddress ?? null,
    launchTime: LaunchTime && Number.isFinite(LaunchTime.getTime()) ? LaunchTime.toISOString() : null,
    tags: Object.fromEntries(tags),
  };
}
