# InfraPilot

InfraPilot is a planned self-service web application for non-technical users
to view and manage authorized Amazon EC2 and RDS resources without opening
the AWS Management Console.

**Status — Task 2.3A, automated backend API testing.** The Express API runs locally and
provides a public liveness endpoint. The frontend, authentication, database,
AWS integration and infrastructure are still planned.

## Planned MVP

- Authenticate users and enforce role-based access control (RBAC) on the backend.
- Show authorized EC2 instances and RDS DB instances, their state and metrics.
- Support permitted EC2 and RDS actions such as starting and stopping instances.
  Confirm disruptive operations and show changes in progress.
- Provide an audit history of requests, actors, affected resources and outcomes.

Development will begin with mocked AWS resources. Termination and permanent
deletion are outside the MVP.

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
| Frontend | React, TypeScript, Tailwind CSS, shadcn/ui |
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

| Command | Purpose |
| --- | --- |
| `pnpm typecheck:backend` | Check backend and test types without writing output |
| `pnpm test:backend` | Run API integration tests on a temporary local server |
| `pnpm build:backend` | Compile TypeScript into `apps/backend/dist/` |
| `pnpm start:backend` | Run the compiled server after building |

Use Ctrl+C to stop the server before switching modes on the same port.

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
