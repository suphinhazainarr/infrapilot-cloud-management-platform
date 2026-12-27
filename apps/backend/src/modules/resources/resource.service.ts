import { resourceRef } from "./identity.js";
import type { ResourceType } from "../../generated/prisma/client.js";
import { createAwsClients } from "../../integrations/aws/aws.clients.js";
import type { EnabledAwsConfig } from "../../integrations/aws/aws.config.js";
import { discoverEc2Instances } from "../../integrations/aws/ec2/ec2.service.js";
import type { Ec2DiscoveryClients } from "../../integrations/aws/ec2/ec2.types.js";
import { discoverRdsInstances } from "../../integrations/aws/rds/rds.service.js";
import type { RdsDiscoveryClients } from "../../integrations/aws/rds/rds.types.js";
import type { ApplicationUser } from "../users/user.middleware.js";
import { publicEc2, publicRds } from "./resource.dto.js";
import { filterAssigned } from "./resource.filter.js";
import type { createAssignmentLookup } from "./resource.repository.js";
import { unavailable, type createCapabilities } from "./resource.capabilities.js";

type Clients = Ec2DiscoveryClients & RdsDiscoveryClients & { destroy(): void };
export class DiscoveryUnavailable extends Error {}

export function createResourceService(
  config: EnabledAwsConfig | { enabled: false },
  lookup: ReturnType<typeof createAssignmentLookup>,
  createClients: (config: EnabledAwsConfig) => Clients = createAwsClients,
  capabilities?: ReturnType<typeof createCapabilities>,
) {
  let clients: Clients | undefined;

  async function discover(type: ResourceType) {
    if (!config.enabled || config.profile !== "infrapilot-dev") throw new DiscoveryUnavailable();
    try {
      clients ??= createClients(config);
      return type === "EC2"
        ? { type, items: await discoverEc2Instances(config, clients) } as const
        : { type, items: await discoverRdsInstances(config, clients) } as const;
    } catch {
      // No partial pages or provider details cross the discovery boundary.
      throw new DiscoveryUnavailable();
    }
  }

  return {
    async list(user: ApplicationUser, type: ResourceType) {
      const assignments = await lookup(user, type);
      if (assignments === null) return null;
      if (!assignments.length) return { resources: [], count: 0, fetchedAt: null };
      if (!config.enabled) throw new DiscoveryUnavailable();

      const result = await discover(type);
      const fetchedAt = new Date().toISOString();
      const items = filterAssigned<(typeof result.items)[number]>(config, assignments, result.items);
      const decisions = await capabilities?.(user, type, items);
      const resources = items.map((item, index) => ({
        ...("instanceId" in item ? publicEc2(item) : publicRds(item)),
        resourceRef: resourceRef(user.id, item.awsAccountId, item.region, type,
          "instanceId" in item ? item.instanceId : item.dbiResourceId),
        lifecycle: decisions?.[index] ?? unavailable(),
      }));
      return { resources, count: resources.length, fetchedAt };
    },
    destroy() {
      clients?.destroy();
      clients = undefined;
    },
  };
}
