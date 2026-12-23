import { isIP } from "node:net";

const port = process.env.PORT ?? "4000";
const host = process.env.HOST ?? "127.0.0.1";
const nodeEnv = process.env.NODE_ENV ?? "development";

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

export const env = { port: Number(port), host, nodeEnv };
