// Running and AWS queue acceptance cannot establish a new OS boot.
// Only a trusted verifier can supply readiness. Never source it from configuration.
export function ec2RebootVerificationReady(): boolean {
  return false;
}
