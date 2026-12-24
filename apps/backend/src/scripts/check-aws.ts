import { createAwsClients } from "../integrations/aws/aws.clients.js";
import { readAwsConfig, type EnabledAwsConfig } from "../integrations/aws/aws.config.js";
import { safeAwsError } from "../integrations/aws/aws.errors.js";
import { verifyAwsIdentity, type IdentityClient } from "../integrations/aws/aws.identity.js";

type ClientFactory = (config: EnabledAwsConfig) => { sts: IdentityClient; destroy(): void };

export async function runAwsCheck(
  source: NodeJS.ProcessEnv,
  createClients: ClientFactory,
  write: (line: string) => void,
): Promise<number> {
  try {
    const config = readAwsConfig(source);
    if (!config.enabled) {
      write("AWS integration: disabled. No AWS request made.");
      return 2;
    }

    write("AWS integration: enabled");
    write(`AWS region: ${config.region}`);
    const clients = createClients(config);
    try {
      await verifyAwsIdentity(clients.sts, config.expectedAccountId);
    } finally {
      clients.destroy();
    }
    write("AWS authentication: successful");
    write("Expected account: verified");
    return 0;
  } catch (error) {
    write(`AWS check failed: ${safeAwsError(error)}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runAwsCheck(process.env, createAwsClients, console.log);
}
