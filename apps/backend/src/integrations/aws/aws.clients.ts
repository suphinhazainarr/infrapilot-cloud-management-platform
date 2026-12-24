import { EC2Client } from "@aws-sdk/client-ec2";
import { RDSClient } from "@aws-sdk/client-rds";
import { STSClient } from "@aws-sdk/client-sts";
import { fromSSO } from "@aws-sdk/credential-provider-sso";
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

export function createAwsClients(config: EnabledAwsConfig) {
  // The SSO session's home region comes from the profile. Service calls use the application region.
  const options = {
    ...transport,
    region: config.region,
    credentials: fromSSO({ profile: config.profile, clientConfig: transport }),
  };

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
