import { User } from "oidc-client-ts";

export function testUser(returnTo = "/") {
  const now = Math.floor(Date.now() / 1000);
  return new User({
    profile: {
      sub: "test-user", email: "test.user@example.invalid", iss: "test", aud: "testclient", iat: now, exp: now + 600,
    },
    token_type: "Bearer",
    access_token: "private-access",
    id_token: "private-id",
    refresh_token: "private-refresh",
    expires_at: now + 600,
    userState: { returnTo },
  });
}
