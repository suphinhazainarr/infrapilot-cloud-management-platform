import { createAwsClients } from "../integrations/aws/aws.clients.js";
import { readAwsConfig, type EnabledAwsConfig } from "../integrations/aws/aws.config.js";
import { safeAwsError } from "../integrations/aws/aws.errors.js";
import { discoverEc2Instances } from "../integrations/aws/ec2/ec2.service.js";
import type { Ec2DiscoveryClients } from "../integrations/aws/ec2/ec2.types.js";

type ClientFactory = (config: EnabledAwsConfig) => Ec2DiscoveryClients & { destroy(): void };

export async function runEc2List(
  source: NodeJS.ProcessEnv,
  createClients: ClientFactory,
  output: Pick<Console, "log" | "table">,
): Promise<number> {
  try {
    const config = readAwsConfig(source);
    if (!config.enabled) {
      output.log("AWS integration: disabled. No AWS request made.");
      return 2;
    }

    const clients = createClients(config);
    try {
      const instances = await discoverEc2Instances(config, clients);
      if (instances.length === 0) {
        output.log(`No eligible EC2 instances found in ${config.region}.`);
      } else {
        // Keep free-form tags (including Name) and private addresses out of terminal output.
        output.log(`Eligible EC2 instances in ${config.region}`);
        output.table(instances.map(({ instanceId, instanceType, state, availabilityZone }) => ({
          instanceId, instanceType, state, availabilityZone,
        })));
      }
      return 0;
    } finally {
      clients.destroy();
    }
  } catch (error) {
    output.log(`EC2 discovery failed: ${safeAwsError(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runEc2List(process.env, createAwsClients, console);
}
