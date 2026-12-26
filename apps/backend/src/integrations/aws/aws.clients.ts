import { EC2Client } from "@aws-sdk/client-ec2";
import { RDSClient } from "@aws-sdk/client-rds";
import { STSClient } from "@aws-sdk/client-sts";
import { fromSSO } from "@aws-sdk/credential-provider-sso";
import { withDiscoveryDeadline } from "./aws.discovery.js";
import type { EnabledAwsConfig } from "./aws.config.js";

const transport = {
  maxAttempts: 2,
  retryMode: "standard",
  ignoreConfiguredEndpointUrls: true,
  requestHandler: {
    connectionTimeout: 3_000,
    requestTimeout: 7_000,
    throwOnRequestTimeout: true,
  },
};

function clientOptions(config: EnabledAwsConfig) {
  // The SSO session's home region comes from the profile. Service calls use the application region.
  return {
    ...transport,
    region: config.region,
    credentials: fromSSO({ profile: config.profile, clientConfig: transport }),
  };
}

export function createAwsClients(config: EnabledAwsConfig) {
  const options = clientOptions(config);
  let sts: STSClient | undefined;
  let ec2: EC2Client | undefined;
  let rds: RDSClient | undefined;

  return {
    get sts() {
      return (sts ??= new STSClient(options));
    },
    get ec2() {
      return (ec2 ??= new EC2Client(options));
    },
    get rds() {
      return (rds ??= new RDSClient(options));
    },
    destroy() {
      sts?.destroy();
      ec2?.destroy();
      rds?.destroy();
    },
  };
}

export const mutationTransport = { ...transport, maxAttempts: 1 } as const;

// Each inspection uses the same temporary credentials for STS and EC2.
async function pinnedOptions(config: EnabledAwsConfig, signal?: AbortSignal) {
  const base = clientOptions(config);
  const credentials = await withDiscoveryDeadline(() => base.credentials(), signal);
  signal?.throwIfAborted();
  return { ...base, credentials };
}

export async function createObservationClients(config: EnabledAwsConfig, signal: AbortSignal) {
  const options = await pinnedOptions(config, signal);
  const sts = new STSClient(options);
  const ec2 = new EC2Client(options);
  return { sts, ec2, destroy() { ec2.destroy(); sts.destroy(); } };
}

export async function createLifecycleClients(config: EnabledAwsConfig) {
  const options = await pinnedOptions(config);
  const sts = new STSClient(options);
  const ec2 = new EC2Client(options);
  let mutation: EC2Client | undefined;
  return {
    sts, ec2,
    get mutation() {
      return (mutation ??= new EC2Client({ ...options, ...mutationTransport }));
    },
    destroy() {
      mutation?.destroy();
      ec2.destroy();
      sts.destroy();
    },
  };
}

export async function createRdsObservationClients(config: EnabledAwsConfig, signal?: AbortSignal) {
  const options = await pinnedOptions(config, signal);
  const sts = new STSClient(options);
  const rds = new RDSClient(options);
  return { sts, rds, destroy() { rds.destroy(); sts.destroy(); } };
}

export async function createRdsLifecycleClients(config: EnabledAwsConfig) {
  const options = await pinnedOptions(config);
  const sts = new STSClient(options);
  const rds = new RDSClient(options);
  let mutation: RDSClient | undefined;
  return {
    sts, rds,
    get mutation() {
      return (mutation ??= new RDSClient({ ...options, ...mutationTransport }));
    },
    destroy() {
      mutation?.destroy();
      rds.destroy();
      sts.destroy();
    },
  };
}
