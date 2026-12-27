# Cognito authentication

InfraPilot uses an Amazon Cognito **User Pool** as the directory for invited
application users. Cognito managed login collects credentials. InfraPilot
never asks for a password. The [backend AWS profile](../aws/README.md)
is separate and provides no application sign-in.

Task 009B added browser sign-in. Task 009C protects the Express identity
endpoint. Live Cognito settings and the end-to-end flow still need verification.
Without valid browser configuration, the app skips OpenID Connect (OIDC)
initialization, disables **Sign in** and keeps the dashboard locked.

## Run locally without AWS

From the repository root, use Node.js 24 and the pinned pnpm version.

```powershell
pnpm install
pnpm typecheck:backend
pnpm test:backend
pnpm build:backend
pnpm typecheck:frontend
pnpm test:frontend
pnpm build:frontend
pnpm dev:frontend
```

Open [the login page](http://localhost:5173/login). With the example
settings, expect a configuration notice and a disabled button. Opening
[/ec2](http://localhost:5173/ec2) should return you to login. Vitest runs
React Testing Library in jsdom with simulated OIDC responses confined to
tests. You need no pool, AWS credentials or running backend for these checks.

The [Node tests](../../apps/backend/tests/auth.test.ts) generate temporary
RSA keys, sign synthetic JWTs and serve the API on loopback. Only public key
retrieval is replaced with local responses. The real verifier handles valid
signatures, tampering, claim failures, key rotation and caching. Other tests
simulate outages and confirm that errors disclose no token or configuration.
No signing keys are saved and the tests make no AWS calls.

## Development pool checklist

Review the intended `InfraPilot-Users` pool and `InfraPilot-Web` client against
this checklist before a live test. These names are labels. Configuration
requires the IDs assigned by Cognito. MFA is deferred for this development setup.

| Setting | Development configuration |
| --- | --- |
| Region and feature plan | `us-west-2`, [Essentials or Plus](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-sign-in-feature-plans.html) for managed login |
| Users | Enable email sign-in. Require email, allow the client to read it and [disable self-registration](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-admin-create-user-policy.html). An administrator invites the test user. |
| Login domain | Choose a Cognito prefix domain, select [managed login](https://docs.aws.amazon.com/cognito/latest/developerguide/managed-login-branding.html) and ensure the app client has a branding style. |
| [App client](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-client-apps.html) | Public single-page application, no client secret, Cognito user pool as the identity provider |
| OAuth grant and scopes | Authorization code only with PKCE S256 in the client. Enable `openid` and `email`. Leave implicit and client credentials grants off. |
| Allowed callback URL | `http://localhost:5173/auth/callback` |
| Allowed sign-out URL | `http://localhost:5173/` |
| Suggested lifetimes | 10 minutes each for access and ID tokens, 60 minutes for the [refresh token](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-refresh-token.html) |

## Configure Vite

When the pool exists, copy [the example](../../apps/frontend/.env.example)
to `apps/frontend/.env.local` and fill in the real public values. Restart
Vite after changes. Vite embeds `VITE_*` values in the browser build. Keep
all secrets, tokens and AWS credentials out of these settings.

| Variable | Expected value |
| --- | --- |
| `VITE_COGNITO_AUTHORITY` | The pool's exact [OIDC issuer](https://docs.aws.amazon.com/cognito/latest/developerguide/federation-endpoints.html), `https://cognito-idp.us-west-2.amazonaws.com/<pool-id>` or `https://issuer-cognito-idp.us-west-2.amazonaws.com/<pool-id>`. The pool ID starts with `us-west-2_`. |
| `VITE_COGNITO_CLIENT_ID` | Public app client ID from that pool |
| `VITE_COGNITO_DOMAIN` | Managed login origin `https://<prefix>.auth.us-west-2.amazoncognito.com` with no path or trailing slash |
| `VITE_COGNITO_REDIRECT_URI` | `http://localhost:5173/auth/callback` |
| `VITE_COGNITO_LOGOUT_URI` | `http://localhost:5173/` including the final slash |

Use the issuer and domain from the same pool. Omit any discovery suffix
from the issuer. Match the registered URLs exactly. Changing `localhost`
to `127.0.0.1` changes the browser origin and breaks transaction continuity.
The Vite proxy still forwards `/api` to `http://127.0.0.1:4000`.

## Sign-in and routing

1. [React Router](../../apps/frontend/src/App.tsx) leaves `/login` and
   `/auth/callback` public. The dashboard waits for session initialization.
   Signed-out visitors go to login. Only the known paths `/`, `/ec2`, `/rds`,
   `/activity`, `/users` and `/settings` can be restored after login. Query
   strings and fragments are discarded. Unsafe destinations fall back to `/`.
2. **Sign in** starts a full-page redirect to Cognito. [react-oidc-context](https://github.com/authts/react-oidc-context)
   provides React session state and callback processing. [oidc-client-ts](https://authts.github.io/oidc-client-ts/)
   handles the protocol, including transaction state and the code exchange.
   [PKCE](https://docs.aws.amazon.com/cognito/latest/developerguide/authorization-endpoint.html)
   sends a SHA-256 challenge up front. The token request must present the
   corresponding verifier, so an intercepted code alone is insufficient.
3. Cognito returns a short-lived code to the callback. The library matches
   the transaction, exchanges the code and supplies the user profile. The app
   removes callback parameters from browser history and routes to the validated
   destination. The dashboard waits for the application profile check.
   If sign-in fails, start again from the login page. Never
   share callback URLs, codes, token contents or raw network traces.

## Session and security boundaries

- The **ID token** supplies profile claims such as email for display. The
  **access token** is the only token accepted by this API. A **refresh token**
  can obtain replacement tokens from Cognito. This client disables silent renewal.
- Tokens live in memory. Only transient OIDC transaction data, including
  state and the PKCE verifier, uses `sessionStorage`. No tokens are saved in
  `localStorage` or added to application URLs. In-memory storage still
  requires protection against scripts running in the page.
- Refreshing the page clears the local user. On expiry, sign in again.
  Cognito's separate [managed login cookie](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-id-token.html)
  can allow another sign-in without a fresh password prompt.
- **Sign out** clears the local user, then visits Cognito's
  [logout endpoint](https://docs.aws.amazon.com/cognito/latest/developerguide/logout-endpoint.html)
  with `client_id` and `logout_uri`. The signed-out return to `/` leads to
  login. Do not assume logout invalidates every previously issued token.
- **Authentication** answers who made the request. **Authorization** decides
  which resources and actions that person may access. Verifying a subject grants no roles or infrastructure access.
  The [resource pages](../../apps/frontend/README.md) use the active profile permissions
  for navigation checks. The API enforces permissions and individual assignments.

## Configure Express

Use the [backend example](../../apps/backend/.env.example) as a reference.
Set the following in the backend environment or an ignored local
`apps/backend/.env`. Restart the server after changes.

| Variable | Value |
| --- | --- |
| `COGNITO_USER_POOL_ID` | Last path segment of `VITE_COGNITO_AUTHORITY`. Use `us-west-2_` followed by letters and digits, with a maximum of 55 characters in total. |
| `COGNITO_CLIENT_ID` | Exact `VITE_COGNITO_CLIENT_ID`. Use the public app client ID, 1–128 letters, digits, underscores or plus signs. |

The [configuration reader](../../apps/backend/src/auth/auth.config.ts) checks
the [ID formats](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_DescribeUserPoolClient.html)
and region locally. It cannot confirm that the IDs exist or belong together.
Missing, blank, incomplete or invalid settings leave the verifier unavailable.
Health stays public and protected requests cannot succeed. No client secret,
IAM credentials or AWS SDK calls are needed. Keep the separate CLI setting
`AWS_INTEGRATION_ENABLED=false`. Existing server and CLI validation still applies.

## How a request is verified

1. [Express](../../apps/backend/src/app.ts) builds the protected router once
   with the validated configuration. When configured, it creates one
   verifier and key cache shared by requests.
   Startup and `GET /api/v1/health` never fetch keys.
2. [requireAuth](../../apps/backend/src/auth/auth.middleware.ts) checks the
   separate Authorization field values received by Node. It requires one
   Bearer credential with a single space and rejects duplicates, comma lists
   and extra words. A proxy in front of Express should also reject duplicates
   before it can discard or merge them.
3. A JSON Web Token (JWT) contains a header, a payload and a signature.
   Anyone can read the payload. The signature lets the server detect changes
   and verify that the holder of the pool's private key signed it.
   [CognitoJwtVerifier](https://github.com/awslabs/aws-jwt-verify) accepts
   the original or updated [Cognito issuer](https://docs.aws.amazon.com/cognito/latest/developerguide/federation-endpoints.html)
   for the configured pool. Other issuers cannot direct the API to a key server.
4. Cognito publishes public keys as a JSON Web Key Set (JWKS) at
   `<issuer>/.well-known/jwks.json`. The verifier uses the header's key
   identifier (`kid`) to select a key and checks the RS256 signature.
   It ignores key URLs in the token. The library caches keys in memory and
   refreshes on an unfamiliar key ID so Cognito can rotate signing keys.
   It limits repeated misses for ten seconds. Each HTTPS attempt has a
   three-second response timeout, with at most one retry for transient failures.
5. The [verification service](../../apps/backend/src/auth/jwt.verifier.ts)
   requires `token_use=access` and checks the public app client against
   [`client_id`](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-access-token.html).
   A matching ID-token audience (`aud`) cannot satisfy this check. Expiration
   (`exp`) is mandatory. A future not-before time (`nbf`) or issue time (`iat`)
   is rejected when present. Keep the server clock accurate.
6. Only after [verification](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-tokens-verifying-a-jwt.html)
   does the middleware set `req.user = { id: sub }` and call the route.
   The subject (`sub`) identifies a user within this pool. It must be a
   nonempty string without whitespace or control characters. Email can
   change or be absent. No token, email, group or permission is attached.

**Revocation limit.** Signature verification uses public keys and local time.
It never asks Cognito whether a session is active. After logout or
[revocation](https://docs.aws.amazon.com/cognito/latest/developerguide/token-revocation.html),
a previously issued access token can still pass these checks until it expires.
Short access token lifetimes limit that window.

## Calling the API

```http
GET /api/v1/auth/me
Authorization: Bearer <access_token>
```

All three outcomes below use JSON and `Cache-Control: no-store`. The successful
response replaces the placeholder with the verified subject.

| Status | Body | Meaning |
| --- | --- | --- |
| 200 | `{"user":{"id":"<sub>"}}` | The access token passed all checks. |
| 401 | `{"error":"Unauthorized"}` | Missing, ambiguous or malformed credentials, or rejected token. Includes `WWW-Authenticate: Bearer`. |
| 503 | `{"error":"Authentication unavailable"}` | No usable configuration, key retrieval failure, malformed key set or unexpected verifier failure. Check configuration or retry later. |

The header check runs first. Missing credentials receive 401 even without
configuration. A well-formed Bearer header then requires an available verifier.
An unknown key after a successful refresh, or another miss during its cooldown,
receives 401. No response includes the underlying exception.

The dashboard does not call this diagnostic. The
[route guard](../../apps/frontend/src/auth/RequireAuth.tsx) takes the in-memory
access token directly from the OIDC context. The
[profile client](../../apps/frontend/src/auth/applicationAccess.ts) sends it
only to the relative same-origin profile path through the Vite proxy, disables
caching and rejects redirects. The app's `useAuthSession()` omits tokens.
Public health uses its own client without an Authorization header.

## Application profile access

```http
GET /api/v1/users/me
Authorization: Bearer <access_token>
```

Both identity routes share the verifier and return `Cache-Control: no-store`.
The diagnostic `/api/v1/auth/me` ends at authentication. Its `user.id` is the
verified Cognito subject even when no profile exists. The application route
uses that exact subject to look up `users.cognito_sub` on each request.
It ignores email, group membership and identity overrides in headers,
query strings or bodies. Only a valid UUID with status `ACTIVE` becomes
`req.applicationUser`. The original `req.user` remains the verified identity.

| Status | JSON response | Meaning |
| --- | --- | --- |
| 200 | `{"user":{"id":"f4cab302-f6c6-43d4-9679-a8320efe4fed","status":"ACTIVE","roles":[],"permissions":[]}}` | Active profile without assignments |
| 401 | `{"error":"Unauthorized"}` | Missing or invalid token, with Bearer challenge |
| 403 | `{"error":"Forbidden"}` | Missing, disabled or invalid profile or unknown grant |
| 503 | `{"error":"Authentication unavailable"}` | Verification unavailable |
| 503 | `{"error":"Application access unavailable"}` | Profile database unavailable or misconfigured |
| 500 | `{"error":"Internal server error"}` | Unexpected lookup failure |

The middleware logs the decision, time, action, resource and a SHA-256
digest of the verified subject to server output. Treat this stable identifier
as sensitive. Restrict log access. No tokens or database errors are logged.
For action routes follow the [middleware order](../rbac/README.md#request-authorization)
and separately check access to the target. Neither the
diagnostic nor browser routing supplies those permissions.

### Dashboard behavior

The guard displays **Checking your access…** while waiting. Only a 200 with
a UUID and `ACTIVE` status mounts the dashboard. A 401 clears the local user
and requires interactive sign-in. A 403 shows **Access denied** and sign-out
without indicating whether a profile exists. A 503, network failure or
eight-second request timeout offers a manual retry. Other failures and
malformed responses show **Unable to verify access**. No API error body
is displayed and no sign-in or retry starts automatically.

The guard keeps the decision and permission list for the current check. It cancels pending
work on unmount or session replacement and ignores stale responses. Logout
and expiry discard the decision. The dashboard does not poll the profile endpoint.
Visible inventory pages poll permitted resource endpoints after 30 seconds.
Rendered inventory can remain visible until refresh or navigation. The server checks access on each request.

Run `pnpm test:frontend` and `pnpm test:backend` for offline coverage.

## Future live verification

Run these checks only after approval for live Cognito use. Keep AWS disabled
for authentication-only checks. An assigned RDS reader can trigger live
discovery when AWS is enabled.

1. Confirm the pool, public client, managed login domain, invited test user,
   grant, scopes and exact callback and sign-out URLs in the checklist.
   Configure both apps with matching public IDs and the actual issuer.
2. Start `pnpm dev:backend` and `pnpm dev:frontend` in separate terminals.
   From `http://localhost:5173`, check that `/api/v1/health` returns 200
   and opening `/api/v1/auth/me` directly returns 401 with a Bearer challenge.
3. With the migrated local database available, open
   `http://localhost:5173/rds` signed out. Sign in with an existing disabled
   test profile. Expect a clean `/rds` URL, a 403 on `/api/v1/users/me`,
   **Access denied**, no dashboard and no automatic health request.
   Sign out. Keep credentials and network traces private.
4. Repeat with an independently approved active test profile. Expect a 200
   on `/api/v1/users/me` before **RDS Databases** appears, followed by the
   public health request and, with rds:read, a resource GET. Check only paths and status codes in the Network
   panel. Do not copy tokens or export traces. If no active profile is
   available, defer this check until one is authorized.
5. Sign out. Verify that Cognito returns to `http://localhost:5173/`, the
   login page appears and a fresh request without credentials gets 401.

## Operation access

[Status and recovery](../api/README.md#operation-status-and-recovery) require an ACTIVE owner, current service read permission and assignment to the scoped immutable registration. ADMIN has no ownership exception. Inventory references and request IDs convey no authority.
