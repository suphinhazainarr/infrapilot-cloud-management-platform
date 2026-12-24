import { createAwsClients } from "../integrations/aws/aws.clients.js";
import { readAwsConfig, type EnabledAwsConfig } from "../integrations/aws/aws.config.js";
import { safeAwsError } from "../integrations/aws/aws.errors.js";
import { discoverRdsInstances } from "../integrations/aws/rds/rds.service.js";
import type { RdsDiscoveryClients } from "../integrations/aws/rds/rds.types.js";

type ClientFactory = (config: EnabledAwsConfig) => RdsDiscoveryClients & { destroy(): void };

export async function runRdsList(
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
      const instances = await discoverRdsInstances(config, clients);
      if (instances.length === 0) {
        output.log(`No eligible RDS DB instances found in ${config.region}.`);
      } else {
        output.log(`Eligible RDS DB instances in ${config.region}`);
        // Only these five fields may reach the terminal. ARNs include the account ID.
        output.table(instances.map(({ dbInstanceIdentifier, engine, dbInstanceClass, status, availabilityZone }) => ({
          dbInstanceIdentifier, engine, dbInstanceClass, status, availabilityZone,
        })));
      }
      return 0;
    } finally {
      clients.destroy();
    }
  } catch (error) {
    output.log(`RDS discovery failed: ${safeAwsError(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runRdsList(process.env, createAwsClients, console);
}
