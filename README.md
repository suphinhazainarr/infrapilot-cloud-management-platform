# InfraPilot

InfraPilot is a planned self-service web application for non-technical users
to view and manage authorized Amazon EC2 and RDS resources without opening
the AWS Management Console.

**Status — Task 008, read-only RDS discovery.** The owner can verify AWS
identity and list eligible EC2 and standalone RDS DB instances from the
local CLI. All three commands are disabled by default. The dashboard
continues to show static examples and the Express health check.

## Planned MVP

- Authenticate users and enforce role-based access control (RBAC) on the backend.
- Show authorized EC2 instances and RDS DB instances, their state and metrics.
- Support permitted EC2 and RDS actions such as starting and stopping instances.
  Confirm disruptive operations and show changes in progress.
- Provide an audit history of requests, actors, affected resources and outcomes.

Approved infrastructure features will use the real AWS SDK. Mock SDK
responses belong only in automated tests. The dashboard fixtures are
illustrative UI data. Termination and permanent deletion are outside the MVP.

## Proposed architecture

The React client will send requests to a single Express backend. The backend
will validate inputs, check permissions for each resource and action, and
coordinate AWS operations using IAM roles and temporary credentials. AWS
credentials will stay out of the browser.

A modular monolith keeps resource management, authorization and auditing in
one deployable backend. This gives the team one place to enforce access rules
while keeping EC2 and RDS logic in separate modules.

| Area | Planned technology |
| --- | --- |
| Frontend | React, TypeScript, React Router, Vite, Tailwind CSS, shadcn/ui and Lucide React |
| Backend | Node.js 24 LTS, Express.js, TypeScript |
| Data storage | PostgreSQL |
| AWS integration | AWS SDK for JavaScript v3 |
| Authentication | Amazon Cognito is proposed. The provider choice is still open. |
| Packaging and infrastructure | Docker, Terraform |
| Continuous integration and monitoring | GitHub Actions, Amazon CloudWatch |

## Repository layout

| Directory | Purpose |
| --- | --- |
| `apps/frontend/` | Web client |
| `apps/backend/` | Backend API and resource management modules |
| `docs/` | Project documentation and design decisions |
| `infrastructure/` | Future infrastructure definitions |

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
| `AWS_INTEGRATION_ENABLED=false` | Disabled by default. Only development can enable the diagnostics. |
| `AWS_REGION=us-west-2` | Only supported service region |
| `AWS_PROFILE=infrapilot-dev` | Example named IAM Identity Center profile. Explicit selection required when enabled. |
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
listing shows. Application authentication and per-resource authorization
are still pending. No HTTP route exposes AWS data. Normal startup, tests
and health checks make no AWS calls. Production access and infrastructure
changes remain disabled.

## Dashboard

**All routes are development-only.** Anyone who can reach the frontend can
open every page. Navigation and active links provide no access control.
Before enabling infrastructure access, the backend must authenticate users
and authorize every request for the specific action and resource.

| Route | Page | Available now |
| --- | --- | --- |
| `/` | Overview | Demo totals, environment filter, paginated resource list and example activity |
| `/ec2` | EC2 Instances | Placeholder for the instance inventory |
| `/rds` | RDS Databases | Placeholder for the database inventory |
| `/activity` | Activity Logs | Placeholder for audit history |
| `/users` | User Access | Placeholder for access management |
| `/settings` | Settings | Placeholder for workspace preferences |
| Other client paths | Page not found | 404 view with a link back to the overview |

[Demo data](apps/frontend/src/lib/demo.ts) is a fixed, typed snapshot.
The environment filter selects the resources used for all four counts, the
table and related activity. Names, states, environments and relative times
are examples. They never update AWS or indicate that an operation succeeded.
There are no management APIs, real metrics, user accounts, persistent
settings, database connections or stored audit logs.

### Frontend architecture

- `react-router` uses `BrowserRouter` and nested routes in
  [App.tsx](apps/frontend/src/App.tsx). [DashboardLayout](apps/frontend/src/layouts/DashboardLayout.tsx)
  keeps the sidebar and header mounted while the active page fills its
  `Outlet`. The desktop sidebar and mobile drawer share
  [navigation metadata](apps/frontend/src/lib/navigation.ts). The five
  planned pages reuse a single placeholder template.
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
| `pnpm test:backend` | Run local API tests and offline AWS diagnostic and discovery tests |
| `pnpm build:backend` | Compile TypeScript into `apps/backend/dist/` |
| `pnpm start:backend` | Run the compiled server after building |

Use Ctrl+C to stop the server before switching modes on the same port.

### Run the frontend

Keep `pnpm dev:backend` running on `127.0.0.1:4000`. After the workspace
install above, run `pnpm dev:frontend` from the repository root in a second
terminal. Open [InfraPilot](http://127.0.0.1:5173). Vite requires port 5173
to be free and will exit if it is occupied.

The header checks `GET /api/v1/health` on load and when you select the
refresh icon beside **Backend connected**. A successful check confirms only
that the local InfraPilot API responded.
Vite forwards `/api` requests to `http://127.0.0.1:4000`, keeping the browser
request on the same origin. If the check fails or times out after eight
seconds, verify the backend host and port, then select **Retry**.

| Command | Purpose |
| --- | --- |
| `pnpm typecheck:frontend` | Check the React code and Vite configuration |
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
AWS connectivity checks. No cloud credentials are needed for local development.
Read [AGENTS.md](AGENTS.md) for the security rules and development workflow.
