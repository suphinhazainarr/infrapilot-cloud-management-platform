# InfraPilot

InfraPilot is a self-service dashboard for viewing assigned Amazon EC2
instances and RDS databases without opening the AWS Management Console.
It refreshes authorized inventory automatically while the page is visible.

**Task 014H.** The dashboard validates [per-resource lifecycle capabilities](docs/api/README.md#lifecycle-capabilities)
before offering Start or Stop. Execution and both observers default to off,
so live controls are disabled by default. [Reboot](docs/aws/reboot.md) has separate
backend flags, both off by default. The dashboard supports authorized RDS
Reboot and keeps EC2 Reboot locked pending trusted boot verification.
Each confirmed intent sends one POST. The dashboard reads
[actor-owned status and unresolved operations](docs/api/README.md#operation-status-and-recovery)
from PostgreSQL after sign-in and reload. Acceptance does not prove completion.
Unknown outcomes stay reserved. Check the [frontend guide](apps/frontend/README.md#lifecycle-controls)
for tracking limits and safe verification with mocked responses.

**Task 014H passed 504 offline tests** (309 backend and 195 frontend).
Both applications passed typechecking and builds. The frontend tests use
mocked responses for enabled Start and Stop, confirmation, cancellation,
session isolation, status transitions and reload recovery.

Earlier disposable PostgreSQL runs passed 11 integration tests across
014E (8), 014F.1 (2) and 014G (1). The last run verified restricted
actor-owned status and recovery with synthetic receipts. These separate
runs did not exercise live AWS mutations or browser-to-AWS recovery.

**443 tests passed across the recorded runs through Task 014E.** The offline
suites passed 282 backend and 153 frontend tests. A separate run passed all
eight integration tests on disposable PostgreSQL 17.12. They verified audit
persistence across reconnects, restricted grants, competing inserts and
claims, and reconciliation transitions with synthetic resource states.
Live AWS lifecycle operations and full server restart recovery remain untested.

The [PostgreSQL integration checks](docs/audit/README.md#disposable-postgresql-verification)
run separately from the offline suites. The [additional concurrency tests](apps/backend/tests/audit.concurrency.integration.ts)
require separate synthetic fixtures and a per-run cluster marker. Never run
them against the application database or its shadow database.

The backend exposes
[GET /api/v1/resources/ec2 and GET /api/v1/resources/rds](docs/api/README.md).
Each requires [RBAC](docs/rbac/README.md) and an explicit
[resource assignment](docs/resources/README.md). AWS is disabled by default.
Express verifies Cognito
access tokens for `GET /api/v1/auth/me` independently of PostgreSQL.
`GET /api/v1/users/me` also requires an active, manually provisioned
profile. Sign-in never creates or activates users. The [inventory pages](apps/frontend/README.md)
and overview show authorized results. The owner's read-only AWS
CLI diagnostics remain separate and disabled by default.

## Implemented milestones

- 012A adds the assignment schema and offline authorization checks.
- 012B adds authenticated read-only EC2 and RDS list APIs.
- 012C connects the EC2 and RDS pages and adds manual refresh.
- 012D adds the live overview and automatic refresh.
- 013A adds the [operation audit schema and migration](docs/audit/README.md).
- 013B adds an [internal audit service](docs/audit/README.md#service-contract)
  and a separate [column grants migration](docs/audit/README.md#owner-deployment).
  Deployment is manual.
- 014B adds [EC2 Start, Stop and Reboot endpoints](docs/api/README.md#ec2-lifecycle)
  behind a separate backend switch. Keep execution disabled.
- 014B.1 adds [internal Start and Stop observation](docs/audit/README.md#ec2-completion-and-recovery).
  It can resume after restart independently of mutation enablement.
- 014C adds [RDS lifecycle endpoints](docs/api/README.md#rds-lifecycle)
  and [RDS reconciliation](docs/audit/README.md#rds-completion-and-recovery).
  The execution switch now covers both services. Keep both observers off.
- 014D introduced confirmation and submission. 014H exercises enabled Start
  and Stop with mocked HTTP only. Check [disabled behavior](apps/frontend/README.md#verify-task-014h-with-execution-disabled)
  without dispatching live requests.

## Planned MVP

- Authenticate users and enforce role-based access control (RBAC) on the backend.
- Show authorized EC2 instances and RDS DB instances, their state and metrics.
- Support permitted EC2 and RDS actions such as starting and stopping instances.
  Confirm disruptive operations and show changes in progress.
- Provide an audit history of requests, actors, affected resources and outcomes.

Backend integrations use the AWS SDK for JavaScript v3. Mock SDK
responses belong only in automated tests. Termination and permanent deletion are outside the MVP.

## Architecture

The React client sends requests to a single Express backend. The backend
validates inputs, checks permissions for each resource and action, and
coordinates AWS operations using IAM roles and temporary credentials. AWS
credentials stay out of the browser.

A modular monolith keeps resource management, authorization and auditing in
one deployable backend. This gives the team one place to enforce access rules
while keeping EC2 and RDS logic in separate modules.

| Area | Planned technology |
| --- | --- |
| Frontend | React, TypeScript, React Router, Vite, Tailwind CSS, shadcn/ui and Lucide React |
| Backend | Node.js 24 LTS, Express.js, TypeScript |
| Data storage | PostgreSQL 17, Prisma ORM and Prisma Migrate |
| AWS integration | AWS SDK for JavaScript v3 |
| Authentication | Amazon Cognito User Pool, OpenID Connect and authorization code with PKCE |
| Packaging and infrastructure | Docker, Terraform |
| Continuous integration and monitoring | GitHub Actions, Amazon CloudWatch |

## Repository layout

| Directory | Purpose |
| --- | --- |
| `apps/frontend/` | Web client |
| `apps/backend/` | Backend API and resource management modules |
| `docs/` | Project documentation and design decisions |
| `infrastructure/` | Local PostgreSQL initialization and future infrastructure definitions |

## Local application database

Cognito handles sign-in and passwords. PostgreSQL stores application
profiles and, after the reviewed migration, the RBAC catalog. The local
[`postgres` service](compose.yaml) is independent of the demonstration RDS
instance. Its named volume retains data across stops. Docker publishes only
to `127.0.0.1:5433` by default because port 5432 was occupied on the development
machine. The container still uses 5432.

Generate the Prisma Client after installation, even when running without
PostgreSQL. Follow the [Windows database guide](docs/database/README.md)
to configure three separate logins and two connection URLs. With those
settings in place, the owner can run the following from the repository root.

```powershell
pnpm db:up
pnpm db:status
pnpm db:migrate:status
# Review all pending SQL and the target before deploying.
pnpm db:migrate:deploy
pnpm db:migrate:status
pnpm db:check
```

Use `pnpm db:down` to stop the service and keep its volume. Use
`pnpm db:migrate` only while authoring a schema change. Startup never runs
migrations. The local diagnostic runs `SELECT 1`. A successful result proves
connectivity only. Check migration status separately.

## Local AWS connectivity

The [AWS setup and troubleshooting guide](docs/aws/README.md) covers manual
IAM review, Identity Center sign-in, diagnostic output, exit codes and a
[proposed regional discovery policy](docs/aws/discovery-policy.json).
**Do not apply the policy for these checks.** The owner can run `pnpm aws:check`
after reviewing the selected account and role. A successful identity check
does not verify read permissions or rule out an administrator role.
This workflow requires an IAM Identity Center organization instance with
an approved account assignment, even for a single account.

| Backend setting | Local behavior |
| --- | --- |
| `AWS_INTEGRATION_ENABLED=false` | Disabled by default. Only development can enable discovery. |
| `AWS_EC2_RECONCILIATION_ENABLED=false` | Separate development observer. Leave disabled during offline verification. |
| `AWS_RDS_RECONCILIATION_ENABLED=false` | Independent RDS observer. Leave disabled. |
| `AWS_RDS_OBSERVATION_MINUTES=90` | RDS observation window in whole minutes from 15 through 360. |
| `AWS_LIFECYCLE_ENABLED=false` | Shared EC2 and RDS execution switch. Leave disabled pending IAM and recovery review. |
| `AWS_REGION=us-west-2` | Only supported service region |
| `AWS_PROFILE=infrapilot-dev` | Named IAM Identity Center profile required for resource API discovery. |
| `AWS_EXPECTED_ACCOUNT_ID=` | Supply the trusted 12-digit account ID locally when enabled. |

The default check prints `AWS integration: disabled. No AWS request made.`
and exits with code 2. A verified live check reports `AWS region: us-west-2`,
`AWS authentication: successful` and `Expected account: verified` and exits
with code 0. On failure (code 1), verify the profile, sign-in and expected
account using the troubleshooting guide. Never share credentials or raw logs.

The [backend AWS module](apps/backend/src/integrations/aws/) separates
configuration, lazy client creation, identity validation and safe errors.
`@aws-sdk/credential-provider-sso` supplies temporary credentials from the
selected profile. `@aws-sdk/client-sts` verifies a non-root assumed role and
the expected account. The EC2 and RDS commands each initialize only their
own service client after STS verification. They share the
[tag checks and discovery deadline](apps/backend/src/integrations/aws/aws.discovery.ts).

### List development EC2 instances

For an **owner-run live check**, first review the profile and its
`ec2:DescribeInstances` permission, sign in and set the variables in the
[PowerShell setup guide](docs/aws/README.md#owner-setup-on-windows).
Run this command from the repository root in that enabled shell.

```powershell
pnpm aws:ec2:list
```

The [CLI](apps/backend/src/scripts/list-ec2.ts) reuses the existing AWS
configuration and destroys its clients on success or failure. The
[discovery service](apps/backend/src/integrations/aws/ec2/ec2.service.ts)
verifies the role and expected account with STS before the first
[DescribeInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeInstances.html)
request in `us-west-2`. Every page requests both `ManagedBy=InfraPilot`
and `Environment=Development`. The [mapper](apps/backend/src/integrations/aws/ec2/ec2.mapper.ts)
checks both tags again with exact case, skips invalid instance IDs and
duplicate tag keys, and excludes terminated instances.

The command follows continuation tokens across all reservations, including
empty pages. It requests 100 results per page. A repeated token, a need for
more than 100 pages, a request error or the 30-second overall deadline
ends discovery with a sanitized error and no partial table.

| Exit | Result |
| --- | --- |
| 0 | Instance ID, type, state and availability zone, or a message if no instances qualify |
| 1 | Invalid configuration, failed verification or incomplete discovery |
| 2 | AWS disabled, no request made |

The [backend DTO](apps/backend/src/integrations/aws/ec2/ec2.types.ts)
also carries the name, region, private IP, ISO launch time and tags.
Missing optional fields are `null`. Free-form tags, including the name,
and private IPs stay out of the table. Treat instance IDs as sensitive.

### List development RDS DB instances

For an **owner-run live check**, review the named profile and its
`rds:DescribeDBInstances` permission. Follow the
[PowerShell setup guide](docs/aws/README.md#owner-setup-on-windows) and run
the following command from the repository root in the enabled shell.

```powershell
pnpm aws:rds:list
```

The [RDS service](apps/backend/src/integrations/aws/rds/rds.service.ts)
verifies the expected account through STS, then uses the AWS SDK v3
`DescribeDBInstancesCommand` in `us-west-2`. The
[RDS API](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DescribeDBInstances.html)
has no tag filter for this operation. The backend can receive regional
inventory outside the eligible set. The [mapper](apps/backend/src/integrations/aws/rds/rds.mapper.ts)
requires both `ManagedBy=InfraPilot` and `Environment=Development` in each
instance's optional [TagList](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DBInstance.html).
Missing or incorrect tags and duplicate keys exclude the instance. There
is no fallback call to `ListTagsForResource`.

Only standalone instances with a valid identifier and a supported standard
RDS engine qualify. The mapper excludes cluster members, read replicas and
sources with reported replicas. A standalone Multi-AZ instance can qualify.
See the [RDS eligibility rules](docs/aws/README.md#rds-discovery) for details.

The service requests up to 100 records per page and follows `Marker` even
across empty pages. It stops on a repeated marker, a need for more than 100
pages or a 30-second deadline including STS. Any failure withholds the table.

The [CLI](apps/backend/src/scripts/list-rds.ts) prints only the DB identifier,
engine, instance class, status and availability zone. A completed read exits
with code 0, including when no instances qualify. Failure exits with code 1
and disabled integration exits with code 2. The [backend DTO](apps/backend/src/integrations/aws/rds/rds.types.ts)
keeps ARNs and tags internal. The command never opens a database connection.

**Security boundary.** The IAM role may have wider visibility than either
listing shows. Application sign-in grants no infrastructure permissions.
The resource APIs return only authorized inventory. Default startup, tests
and health checks make no AWS calls. The explicitly enabled observer can
contact AWS after the server begins listening. Production infrastructure access
and changes remain disabled.

### EC2 and RDS lifecycle safety

Use [offline verification](docs/api/README.md#offline-owner-verification).
Review the [RDS restrictions and charges](docs/aws/README.md#rds-lifecycle-safety).
Only assigned standalone Single-AZ PostgreSQL development instances qualify.
RDS automatically restarts stopped databases after seven consecutive days.
Storage and backup costs continue while stopped.
The [AWS prerequisites](docs/aws/README.md#ec2-lifecycle-prerequisites)
extend beyond discovery. A positive DryRun does not establish that disallowed
targets are denied. No live testing is authorized by this change.
The [audit recovery design](docs/audit/README.md#ec2-completion-and-recovery)
allows verified Start and Stop outcomes to release their reservations.
EC2 Reboot and UNKNOWN outcomes retain reservations. RDS Reboot requires
durable transition evidence and a later verified available state. Keep both
Reboot switches off pending review.

## Frontend authentication

Run `pnpm dev:frontend` and open [Sign in](http://localhost:5173/login).
Without a configured pool, **Configuration required** and a disabled
**Sign in** button are expected. No AWS account or backend is needed to
view that screen. There is no local sign-in shortcut.

When the pool exists, copy [the example](apps/frontend/.env.example) to
`apps/frontend/.env.local`, enter the public issuer, app client ID and
managed login domain, then restart Vite. Register the exact callback
`http://localhost:5173/auth/callback` and sign-out URL `http://localhost:5173/`.
See the [authentication guide](docs/auth/README.md) for the five browser
settings, Cognito checklist, session behavior and offline testing.

`react-oidc-context` connects React to the OIDC session and processes the
callback once. `oidc-client-ts` manages the authorization code flow, state,
nonce validation and PKCE S256. The app requests `openid email`. Tokens
stay in memory, while temporary transaction state uses `sessionStorage`.
Refreshing the page or reaching token expiry requires signing in again.
Signing out clears the local user and redirects through Cognito's logout
endpoint. Keep credentials and secrets out of all `VITE_*` settings.

## Backend authentication

Set `COGNITO_USER_POOL_ID` to the `us-west-2` pool ID from the frontend
issuer and `COGNITO_CLIENT_ID` to the same public app client ID as
`VITE_COGNITO_CLIENT_ID`. Both are blank in the [backend example](apps/backend/.env.example).
Restart Express after changes. No client secret or AWS profile is required.
Leave `AWS_INTEGRATION_ENABLED=false` for application sign-in.

Send one `Authorization: Bearer <access_token>` header to `GET /api/v1/auth/me`.
The [middleware](apps/backend/src/auth/auth.middleware.ts) uses a shared
[Cognito verifier](apps/backend/src/auth/jwt.verifier.ts) to check the
signature, issuer, client, token type, times and subject. It retrieves public
signing keys on demand. Only the verified subject is returned as `user.id`.
The response carries `Cache-Control: no-store`.

Use the same header on `GET /api/v1/users/me` to obtain the internal UUID,
`ACTIVE` status, roles and permissions. Missing and disabled profiles both receive 403.
Unavailable profile storage returns 503. Review the
[profile contract](docs/auth/README.md#application-profile-access) and
[migration and provisioning steps](docs/database/README.md#manual-profile-provisioning).
Active status grants no roles or resource permissions.

Missing or invalid credentials return 401 with a Bearer challenge. A Bearer
request returns 503 if either setting is missing or invalid, or if required
signing keys cannot be retrieved. Public `GET /api/v1/health` remains available.
The dashboard guard checks the active profile before mounting any dashboard
content. Public health requests carry no authorization header. See the
[API example and live checklist](docs/auth/README.md#calling-the-api)
for token selection, error handling and the limits of revocation checks.

## Dashboard

The [route guard](apps/frontend/src/auth/RequireAuth.tsx) protects the
dashboard layout and all its pages. The header displays the signed-in
email when available and provides **Sign out**. No role is inferred.
Browser routing controls the UI only. The backend authenticates the caller
of `/api/v1/auth/me`. The resource APIs additionally check permissions and assignments.

| Route | Page | Available now |
| --- | --- | --- |
| `/login` | Sign in | Public entry to Cognito managed login |
| `/auth/callback` | OIDC callback | Public sign-in response handling |
| `/` | Overview | Authorized totals, environment filter, paginated resources and activity placeholder |
| `/ec2` | EC2 Instances | Authorized inventory, status totals, manual and automatic refresh |
| `/rds` | RDS Databases | Authorized databases, configuration, manual and automatic refresh |
| `/activity` | Activity Logs | Placeholder for audit history |
| `/users` | User Access | Placeholder for access management |
| `/settings` | Settings | Placeholder for workspace preferences |
| Other client paths | Page not found | 404 view with a link back to the overview |

Overview reads permitted EC2 and RDS collections concurrently using the
in-memory access token. Totals and rows use the same environment filter.
EC2 `running` and RDS `available` are active. Only `stopped` counts as
stopped. All other states count separately. Failed reads clear affected
rows. Incomplete totals are labeled and unavailable counts show a dash.
Only successful reads can confirm an empty inventory.

The visible resource page polls each permitted service 30 seconds after
success. Manual refresh resets the timer. Hidden tabs abort reads and
resume on return. Leaving a route cancels its inventory reads. Pending
lifecycle requests belong to the authenticated dashboard session.
Access failures stop polling for the affected service or session. Temporary
failures back off before pausing. Multiple users or tabs can increase AWS
discovery calls and throttling. Polling performs no infrastructure changes.
[Lifecycle controls](apps/frontend/README.md#lifecycle-controls) require fresh
capabilities after a terminal receipt. The dashboard has no
live metrics or audit history endpoint.
See the [refresh details](apps/frontend/README.md#refresh-and-failures)
and [owner verification steps](apps/frontend/README.md#owner-verification).

### Frontend architecture

- `react-router` uses `BrowserRouter` and nested routes in
  [App.tsx](apps/frontend/src/App.tsx). [DashboardLayout](apps/frontend/src/layouts/DashboardLayout.tsx)
  keeps the sidebar and header mounted while the active page fills its
  `Outlet`. The desktop sidebar and mobile drawer share
  [navigation metadata](apps/frontend/src/lib/navigation.ts). The three
  remaining unfinished pages reuse a single placeholder template.
- A single `BackendStatus` in the header owns the connection state across
  page changes. The [health client](apps/frontend/src/lib/health.ts) verifies
  HTTP 200 and both expected JSON fields. Leaving the dashboard cancels a
  pending request. The indicator shows the last check, with no background polling.
- [shadcn/ui configuration](apps/frontend/components.json) uses the existing
  Tailwind CSS v4 Vite plugin. Both Vite and TypeScript resolve `@/` to
  `apps/frontend/src/`. Only Button, Badge, Card and Sheet are included as
  local components under `components/ui`.
- `@radix-ui/react-dialog` handles the mobile sheet's focus and dismissal.
  `@radix-ui/react-slot` lets a link or trigger reuse a button without nesting
  interactive elements. `class-variance-authority` defines style variants.
  `clsx` and `tailwind-merge` combine conditional classes and resolve conflicting
  Tailwind utilities.

## Development

The pnpm workspace covers `apps/*`. The root [package.json](package.json)
specifies Node.js 24.x and pins pnpm 10.34.4. Check your local versions with
`node --version` and `pnpm --version`.

### Run the backend

From the repository root, install dependencies and start the development server.

```sh
pnpm install
pnpm db:generate
pnpm dev:backend
```

Development mode watches TypeScript files for changes. Both development and
compiled execution use Node's optional environment file support. To override
the defaults, copy [apps/backend/.env.example](apps/backend/.env.example) to
`apps/backend/.env` locally. Existing environment variables take precedence.
The defaults are `HOST=127.0.0.1`, `PORT=4000` and `NODE_ENV=development`.
Development accepts only loopback hosts. AWS settings are optional while disabled.

| Command | Purpose |
| --- | --- |
| `pnpm typecheck:backend` | Check backend and test types without writing output |
| `pnpm db:validate` | Validate the Prisma schema without a running database |
| `pnpm test:backend` | Run local API, signed JWT, database and AWS tests offline |
| `pnpm build:backend` | Compile TypeScript into `apps/backend/dist/` |
| `pnpm start:backend` | Run the compiled server after building |

Use Ctrl+C to stop the server before switching modes on the same port.

### Run the frontend

Keep `pnpm dev:backend` running on `127.0.0.1:4000`. After the workspace
install above, run `pnpm dev:frontend` from the repository root in a second
terminal. Open [InfraPilot](http://localhost:5173). Vite requires port 5173
to be free and will exit if it is occupied.

Sign-in requires an active profile to open the dashboard. A missing or disabled
profile shows **Access denied** with a sign-out option. A temporary access
check failure offers **Try again** without automatically repeating sign-in.
The authorized dashboard checks `GET /api/v1/health` on load and when you select the
refresh icon beside **Backend connected**. A successful check confirms only
that the local InfraPilot API responded.
Vite forwards `/api` requests to `http://127.0.0.1:4000`, keeping the browser
request on the same origin. If the check fails or times out after eight
seconds, verify the backend host and port, then select **Retry**.

| Command | Purpose |
| --- | --- |
| `pnpm typecheck:frontend` | Check the React code and Vite configuration |
| `pnpm test:frontend` | Run offline authentication, inventory, lifecycle and routing tests in jsdom |
| `pnpm build:frontend` | Type-check and build into `apps/frontend/dist/` |
| `pnpm preview:frontend` | Serve the build locally at the URL printed by Vite |

Vite handles direct navigation and browser history locally. A future static
host must forward `/api` to the backend and fall back to `index.html` for
client routes, including the in-app 404 view.

### Check liveness

Open [GET /api/v1/health](http://127.0.0.1:4000/api/v1/health) with the
default settings. A running server returns HTTP 200 with this JSON body.

```json
{
  "status": "ok",
  "service": "infrapilot-api"
}
```

This endpoint checks only that the API responds. It performs no database or
AWS connectivity checks. Readiness would also check required dependencies.
No cloud credentials are needed for local development.
Read [AGENTS.md](AGENTS.md) for the security rules and development workflow.
