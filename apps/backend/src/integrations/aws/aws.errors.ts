const messages = {
  configuration: "Use true or false for AWS_INTEGRATION_ENABLED. Enable only in development.",
  region: "AWS_REGION must be us-west-2.",
  profile: "Select a non-default named IAM Identity Center profile with AWS_PROFILE.",
  account: "AWS_EXPECTED_ACCOUNT_ID must contain exactly 12 digits.",
  mismatch: "Account verification failed. Check the selected profile and expected account.",
  root: "Root identities are not permitted.",
  identity: "Could not verify the expected role identity.",
  missing: "Credentials unavailable. Check the named SSO profile and sign in.",
  expired: "Credentials expired. Renew the selected SSO session.",
  denied: "Access denied. Review the profile assignment and IAM permissions.",
  network: "Network error. Check connectivity to AWS.",
  timeout: "AWS request timed out. Check connectivity and retry.",
  pagination: "EC2 discovery stopped at a repeated page token or the page limit. No results shown.",
  rdsPagination: "RDS discovery stopped at a repeated marker or the page limit. No results shown.",
  unexpected: "Unexpected AWS error. Review the local AWS setup.",
};

export class AwsCheckError extends Error {
  constructor(readonly reason: keyof typeof messages) {
    super(messages[reason]);
  }
}

// Only fixed strings cross the CLI boundary. SDK errors can contain identifiers and tokens.
export function safeAwsError(error: unknown): string {
  if (error instanceof AwsCheckError) return messages[error.reason];
  if (!error || typeof error !== "object") return messages.unexpected;

  const codes = ["name" in error && error.name, "code" in error && error.code];
  for (const code of codes) {
    switch (code) {
      case "ExpiredToken":
      case "ExpiredTokenException":
      case "TokenRefreshRequired":
      case "UnauthorizedException":
        return messages.expired;
      case "AccessDenied":
      case "AccessDeniedException":
      case "ForbiddenException":
      case "UnauthorizedOperation":
        return messages.denied;
      case "AbortError":
      case "TimeoutError":
      case "RequestTimeout":
      case "RequestTimeoutException":
      case "ETIMEDOUT":
        return messages.timeout;
      case "NetworkingError":
      case "ENOTFOUND":
      case "EAI_AGAIN":
      case "ECONNRESET":
      case "ECONNREFUSED":
      case "ENETUNREACH":
      case "EHOSTUNREACH":
        return messages.network;
      case "InvalidClientTokenId":
      case "UnrecognizedClientException":
      case "CredentialsError":
        return messages.missing;
    }
  }

  // The SSO provider may wrap an expired token in a generic provider error.
  if (codes.includes("CredentialsProviderError") || codes.includes("TokenProviderError")) {
    const detail = "message" in error && typeof error.message === "string" ? error.message : "";
    if (/expired|could not be refreshed|no longer valid/i.test(detail)) return messages.expired;
    if (/timed? ?out|timeout/i.test(detail)) return messages.timeout;
    if (/ENOTFOUND|ECONN|EAI_AGAIN|ENETUNREACH/i.test(detail)) return messages.network;
    if (/access ?denied|forbidden|no access/i.test(detail)) return messages.denied;
    return messages.missing;
  }
  return messages.unexpected;
}
