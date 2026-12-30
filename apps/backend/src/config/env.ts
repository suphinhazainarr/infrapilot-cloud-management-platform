import { isIP } from "node:net";
import { readAuthConfig } from "../auth/auth.config.js";
import { readDatabaseConfig } from "../database/database.config.js";
import { readAwsConfig } from "../integrations/aws/aws.config.js";
import { ec2RebootVerificationReady } from "../integrations/aws/ec2/reboot.js";

export function readEnv(source: NodeJS.ProcessEnv) {
  const port = source.PORT ?? "4000";
  const host = source.HOST ?? "127.0.0.1";
  const nodeEnv = source.NODE_ENV ?? "development";

  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error("PORT must be an integer from 1 to 65535.");
  }

  const hostnameLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
  if (!isIP(host) && (host.length > 253 || /^[\d.]+$/.test(host) ||
      !host.split(".").every((label) => hostnameLabel.test(label)))) {
    throw new Error("HOST must be an IP address or hostname.");
  }

  if (!["development", "test", "production"].includes(nodeEnv)) {
    throw new Error("NODE_ENV must be development, test or production.");
  }
  const loopback = host.toLowerCase() === "localhost" || host === "::1" ||
    (isIP(host) === 4 && host.startsWith("127."));
  if (nodeEnv === "development" && !loopback) {
    throw new Error("HOST must be a loopback address during development.");
  }

  const aws = readAwsConfig(source);
  function enabled(name: string) {
    const value = source[name] ?? "false";
    if (value !== "false" && (value !== "true" || !aws.enabled || aws.profile !== "infrapilot-dev")) {
      throw new Error("Invalid " + name + " or incompatible AWS configuration.");
    }
    return value === "true";
  }

  const minutes = source.AWS_RDS_OBSERVATION_MINUTES ?? "90";
  if (!/^[1-9][0-9]{0,2}$/.test(minutes) || Number(minutes) < 15 || Number(minutes) > 360) {
    throw new Error("AWS_RDS_OBSERVATION_MINUTES must be an integer from 15 to 360.");
  }

  const lifecycleEnabled = enabled("AWS_LIFECYCLE_ENABLED");
  const reconciliationEnabled = enabled("AWS_EC2_RECONCILIATION_ENABLED");
  const rdsReconciliationEnabled = enabled("AWS_RDS_RECONCILIATION_ENABLED");
  return {
    ec2RebootApproved: enabled("AWS_EC2_REBOOT_ENABLED") && lifecycleEnabled && reconciliationEnabled &&
      ec2RebootVerificationReady(),
    rdsRebootApproved: enabled("AWS_RDS_REBOOT_ENABLED") && lifecycleEnabled && rdsReconciliationEnabled,
    reconciliationEnabled, rdsReconciliationEnabled,
    rdsObservationMs: Number(minutes) * 60_000,
    port: Number(port), host, nodeEnv,
    aws, lifecycleEnabled,
    auth: readAuthConfig(source),
    database: readDatabaseConfig(source),
  };
}
