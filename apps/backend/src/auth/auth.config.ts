export type AuthConfig = {
  userPoolId: string;
  clientId: string;
};

// Unconfigured authentication must leave liveness available and protected routes closed.
export function readAuthConfig(source: NodeJS.ProcessEnv): AuthConfig | null {
  const userPoolId = source.COGNITO_USER_POOL_ID;
  const clientId = source.COGNITO_CLIENT_ID;
  if (
    !userPoolId || userPoolId.length > 55 || !/^us-west-2_[A-Za-z0-9]+$/.test(userPoolId) ||
    !clientId || !/^[\w+]{1,128}$/.test(clientId)
  ) return null;

  return { userPoolId, clientId };
}
