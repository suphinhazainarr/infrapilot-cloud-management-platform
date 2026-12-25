import { isIP } from "node:net";
import { readAuthConfig } from "../auth/auth.config.js";
import { readDatabaseConfig } from "../database/database.config.js";
import { readAwsConfig } from "../integrations/aws/aws.config.js";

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

  return {
    port: Number(port), host, nodeEnv,
    aws: readAwsConfig(source),
    auth: readAuthConfig(source),
    database: readDatabaseConfig(source),
  };
}
