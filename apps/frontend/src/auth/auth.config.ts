import { InMemoryWebStorage, WebStorageStateStore, type UserManagerSettings } from "oidc-client-ts";
import { navigation } from "@/lib/navigation";

export const callbackPath = "/auth/callback";

// Store only known dashboard paths in the OIDC transaction. Check again on return.
export function dashboardPath(value: unknown): string {
  return navigation.find(({ path }) => path === value)?.path ?? "/";
}

export function readAuthConfig(env: Record<string, unknown>, origin: string) {
  const authority = env.VITE_COGNITO_AUTHORITY;
  const clientId = env.VITE_COGNITO_CLIENT_ID;
  const domain = env.VITE_COGNITO_DOMAIN;
  const redirectUri = env.VITE_COGNITO_REDIRECT_URI;
  const logoutUri = env.VITE_COGNITO_LOGOUT_URI;

  if (
    typeof authority !== "string" ||
    !/^https:\/\/(?:issuer-)?cognito-idp\.us-west-2\.amazonaws\.com\/us-west-2_[a-zA-Z0-9]+$/.test(authority) ||
    typeof clientId !== "string" || !/^[\w+]{1,128}$/.test(clientId) ||
    typeof domain !== "string" ||
    !/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.auth\.us-west-2\.amazoncognito\.com$/.test(domain) ||
    (origin !== "http://localhost:5173" && !origin.startsWith("https://")) ||
    redirectUri !== origin + callbackPath || logoutUri !== origin + "/"
  ) return null;

  return { authority, clientId, domain, redirectUri, logoutUri };
}

export type AuthConfig = NonNullable<ReturnType<typeof readAuthConfig>>;

export function oidcSettings(config: AuthConfig): UserManagerSettings {
  return {
    authority: config.authority,
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: "openid email",
    disablePKCE: false,
    automaticSilentRenew: false,
    loadUserInfo: false,
    redirectMethod: "replace",
    requestTimeoutInSeconds: 15,
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
    stateStore: new WebStorageStateStore({ store: window.sessionStorage, prefix: "infrapilot.oidc." }),
  };
}

// Cognito managed login uses logout_uri instead of the generic OIDC end-session parameters.
export function logoutUrl(config: AuthConfig) {
  const url = new URL("/logout", config.domain);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("logout_uri", config.logoutUri);
  return url.href;
}
