import { AwsCheckError } from "./aws.errors.js";

const region = "us-west-2";

export type EnabledAwsConfig = {
  enabled: true;
  region: typeof region;
  profile: string;
  expectedAccountId: string;
};

export function readAwsConfig(source: NodeJS.ProcessEnv): EnabledAwsConfig | { enabled: false } {
  const enabled = source.AWS_INTEGRATION_ENABLED ?? "false";
  // A disabled backend must also work on a machine configured for unrelated AWS projects.
  if (enabled === "false") return { enabled: false };

  if (enabled !== "true" || (source.NODE_ENV ?? "development") !== "development") {
    throw new AwsCheckError("configuration");
  }
  if ((source.AWS_REGION ?? region) !== region) {
    throw new AwsCheckError("region");
  }

  const profile = source.AWS_PROFILE;
  if (!profile || profile.toLowerCase() === "default" || !/^[A-Za-z0-9_][A-Za-z0-9_.@+-]*$/.test(profile)) {
    throw new AwsCheckError("profile");
  }

  const expectedAccountId = source.AWS_EXPECTED_ACCOUNT_ID;
  if (!expectedAccountId || !/^\d{12}$/.test(expectedAccountId)) {
    throw new AwsCheckError("account");
  }

  return { enabled: true, region, profile, expectedAccountId };
}
