import { GetCallerIdentityCommand, type GetCallerIdentityCommandOutput } from "@aws-sdk/client-sts";
import { AwsCheckError } from "./aws.errors.js";

export interface IdentityClient {
  send(
    command: GetCallerIdentityCommand,
    options: { abortSignal: AbortSignal },
  ): Promise<Pick<GetCallerIdentityCommandOutput, "Account" | "Arn">>;
}

export async function verifyAwsIdentity(client: IdentityClient, expectedAccountId: string, signal?: AbortSignal): Promise<void> {
  const timeout = AbortSignal.timeout(20_000);
  const { Account, Arn } = await client.send(new GetCallerIdentityCommand({}), {
    abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });

  if (!Account || !Arn) throw new AwsCheckError("identity");
  if (Account !== expectedAccountId) throw new AwsCheckError("mismatch");
  if (Arn === `arn:aws:iam::${Account}:root`) throw new AwsCheckError("root");

  // Identity Center credentials represent an assumed role. Reject unknown or inconsistent ARNs.
  const role = /^arn:aws:sts::(\d{12}):assumed-role\/[^/\s]+\/[^/\s]+$/.exec(Arn);
  if (role?.[1] !== Account) throw new AwsCheckError("identity");
}
