# InfraPilot contributor guide

## Objective

Build a secure self-service web application so non-technical users can view and
manage only their authorized Amazon EC2 and RDS resources without using the AWS
Management Console.

## Architecture and technology

Use a pnpm monorepo. Keep the backend a modular monolith so authorization,
resource operations and auditing can share one application boundary. Organize
code by responsibility within that backend. Avoid premature microservices and
unnecessary abstractions.

| Location | Intended responsibility and stack |
| --- | --- |
| `apps/frontend/` | React and TypeScript with Tailwind CSS and shadcn/ui |
| `apps/backend/` | Node.js 24 LTS, Express.js, TypeScript, PostgreSQL and the AWS SDK for JavaScript v3 |
| `docs/` | Project documentation and architectural decisions |
| `infrastructure/` | Future infrastructure definitions using Terraform |

The plan includes Docker for packaging, GitHub Actions for CI and CloudWatch
for observability. Amazon Cognito is a candidate for authentication. The
identity provider has not been finalized.

## Security and operational safety

- Use the real AWS SDK for JavaScript v3 in backend integrations. Mock SDK
  responses only in automated tests. The static dashboard examples are UI
  fixtures and must never act as an infrastructure provider.
- Never perform real AWS operations without explicit user authorization.
  Do not create billable cloud resources. Keep AWS disabled by default.
  Task 4.1 permits only an owner-run, local STS identity diagnostic after
  profile and IAM review. Never run live checks as part of implementation or tests.
- Restrict local connectivity to a named IAM Identity Center profile, the
  expected account, non-root role credentials and service region us-west-2.
  Keep production integration disabled. See [AWS setup](docs/aws/README.md).
  Do not expose identity or resource data through HTTP before application
  authentication and authorization are implemented. Keep liveness independent.
- Never hardcode credentials or secrets. Never expose AWS credentials in
  frontend code, browser configuration or responses. Use IAM roles and
  temporary credentials on the backend.
- Apply least privilege and deny access by default. Enforce authorization on
  the backend for every request, including reads. Validate all inputs and
  check the caller's permission for the specific resource and action.
- Require explicit confirmation before disruptive infrastructure operations.
  Exclude termination and permanent deletion from the MVP.
- Account for concurrent requests, retries and asynchronous AWS state
  transitions. Check current state before acting and distinguish an accepted
  request from a completed operation.
- Maintain audit logs for access decisions and operations. Record the actor,
  action, resource, time and outcome without logging secrets.

## Development workflow

1. Implement one manageable, approved task at a time. Do not implement future
   features without approval.
2. Use Node.js 24.x and the pnpm version pinned in the root `package.json`.
   Keep the design simple and maintainable. Explain important architectural
   decisions and their trade-offs.
3. Review the changes and run checks appropriate to the task before committing.
   Report what was verified and any checks that could not run.
4. Do not automatically commit or push. Wait for explicit instructions.
