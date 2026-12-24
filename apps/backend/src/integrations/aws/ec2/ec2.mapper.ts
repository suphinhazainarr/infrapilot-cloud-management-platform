import type { Instance } from "@aws-sdk/client-ec2";
import type { Ec2InstanceDto } from "./ec2.types.js";

export const requiredEc2Tags = {
  ManagedBy: "InfraPilot",
  Environment: "Development",
} as const;

export function mapEligibleInstance(instance: Instance, region: string): Ec2InstanceDto | null {
  const { InstanceId, State, LaunchTime } = instance;
  if (!InstanceId || !/^i-(?:[0-9a-f]{8}|[0-9a-f]{17})$/.test(InstanceId)) return null;

  // Only the low byte of the EC2 state code is public. Terminated instances can linger in results.
  if (State?.Name === "terminated" || (State?.Code !== undefined && (State.Code & 0xff) === 48)) {
    return null;
  }

  const tags = new Map<string, string | null>();
  for (const { Key, Value } of instance.Tags ?? []) {
    if (!Key) continue;
    if (tags.has(Key)) return null;
    tags.set(Key, Value ?? null);
  }
  for (const [key, value] of Object.entries(requiredEc2Tags)) {
    if (tags.get(key) !== value) return null;
  }

  return {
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
