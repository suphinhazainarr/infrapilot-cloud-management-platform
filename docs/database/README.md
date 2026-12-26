# Local PostgreSQL for InfraPilot

Amazon Cognito signs users in and manages their passwords. A valid token
identifies a person. It cannot tell InfraPilot whether the corresponding
application profile is disabled or which server that person may manage.
PostgreSQL provides a place for these application-specific decisions.

Task 010B adds a read-only profile lookup for `GET /api/v1/users/me`.
Signing in never creates a profile. `GET /api/v1/auth/me` returns the
verified Cognito subject independently of PostgreSQL. No application
administrators are seeded and no HTTP route writes profiles.

Task 011A adds the [RBAC schema and catalog](../rbac/README.md). The migration
creates no user assignments and grants no runtime access to RBAC data.
Task 011B adds eight column-level SELECT grants for the profile lookup.
Task 012A adds [resource assignments](../resources/README.md) and seven more lookup columns.
Missing grants can cause a 503 even for active users.

Task 013A adds [audit operations](../audit/README.md) and a unique index on
the managed resource identity for its composite foreign key. That migration grants no runtime access.
Task 013B adds a separate [column grants migration](../../apps/backend/prisma/migrations/20261226020000_grant_audit_operations/migration.sql)
for the internal audit repository. It permits 7 read, 10 insert and 10
update columns. All profile, RBAC and resource lookups stay read-only. See the [owner checks](../audit/README.md#owner-deployment)
before deployment and inspect the SQL-only constraints after deployment.

**Keep the databases separate.** This application uses a local PostgreSQL 17
container. The AWS instance `infrapilot-demo-rds` is a demonstration resource
for infrastructure discovery. Never use it for application data, migrations,
shadow operations or integration tests. No AWS credentials are needed here.

## Windows setup

Run all PowerShell commands from the repository root. Use Node.js 24.x,
pnpm 10.34.4 and Docker Desktop with Linux containers. The following steps
generate code and check its schema without starting a database.

```powershell
Set-Location -LiteralPath 'D:\infrapilot'
pnpm install
pnpm db:generate
pnpm db:validate
```

### 1. Prepare local settings

The following commands copy only missing files. They preserve the existing
backend environment, including any Cognito and AWS settings.

```powershell
if (-not (Test-Path -LiteralPath '.env')) {
    Copy-Item -LiteralPath '.env.example' -Destination '.env'
}
if (-not (Test-Path -LiteralPath 'apps/backend/.env')) {
    Copy-Item -LiteralPath 'apps/backend/.env.example' -Destination 'apps/backend/.env'
}
if (-not (Test-Path -LiteralPath 'apps/backend/.env.migrations')) {
    Copy-Item -LiteralPath 'apps/backend/.env.migrations.example' -Destination 'apps/backend/.env.migrations'
}
```

Use a password manager to generate **three different strong passwords**.
Random 64-character hexadecimal values avoid quoting and URL escaping issues.
Edit the files privately in an editor. Replace every angle-bracket placeholder.
Keep all three files out of version control and avoid pasting secrets into
PowerShell history. Environment variables already set in the shell can take
precedence over file values.

**Root `.env` for Docker Compose** uses raw password values.

```dotenv
POSTGRES_PASSWORD=<bootstrap-password>
MIGRATION_PASSWORD=<migration-password>
APP_PASSWORD=<runtime-password>
POSTGRES_PORT=5433
```

**`apps/backend/.env` for Express and the diagnostic** uses the password from
`APP_PASSWORD`. Add this line if the file already existed.

```dotenv
DATABASE_URL=postgresql://infrapilot_app:<encoded-runtime-password>@127.0.0.1:5433/infrapilot
```

**`apps/backend/.env.migrations` for the Prisma CLI** uses the password from
`MIGRATION_PASSWORD`. The API never loads this file.

```dotenv
MIGRATION_DATABASE_URL=postgresql://infrapilot_migrator:<encoded-migration-password>@127.0.0.1:5433/infrapilot
```

For each URL, percent-encode the password only. Leave ASCII letters, digits,
`-`, `.`, `_` and `~` unchanged. For example, `@` becomes `%40` and `%`
becomes `%25`. Never send a password to a third-party encoding site.
The [URL checks](../../apps/backend/src/database/database.config.ts) require
`postgresql://` or `postgres://`, the expected login, a nonblank password,
literal `127.0.0.1`, an explicit TCP port and the correct database name.
Query strings and fragments are rejected to prevent connection overrides.
Missing or invalid runtime settings leave database access unavailable.
The server can still answer health checks.

### 2. Start PostgreSQL

Only proceed when ready to create local persistent data. Start Docker Desktop.
Port 5432 was occupied on this Windows machine, so the host default is 5433.
The first command below should return no listener. If one exists, select an
unused host port in all three files before starting.

```powershell
Get-NetTCPConnection -State Listen -LocalPort 5433 -ErrorAction SilentlyContinue
docker compose config --quiet
pnpm db:up
pnpm db:status
```

[Docker Compose](../../compose.yaml) describes one service, `postgres`.
It runs the [official postgres:17 image](https://hub.docker.com/_/postgres)
and publishes container port 5432 only on the host's IPv4 loopback interface.
`db:up` waits for the TCP [pg_isready](https://www.postgresql.org/docs/17/app-pg-isready.html)
health check. A healthy server may still reject the application login.
There is no automatic restart policy. Start the service explicitly when needed.

### 3. Apply the reviewed migration and verify

Review the pending migrations before deploying. An installation current
through 010B needs `20261225010000_create_rbac` followed by
`20261225020000_grant_rbac_lookup`. Also review `20261225030000_create_resource_assignments`, followed by `20261226010000_create_audit_operations` and
`20261226020000_grant_audit_operations`. A fresh installation
also needs the users table and lookup grant.
Confirm the local target and stop if there are unrelated pending changes.
The first status command may report pending migrations with exit code 1.
Use the runtime diagnostic separately to test the restricted login.

```powershell
Set-Location -LiteralPath 'D:\infrapilot'
pnpm db:status
pnpm db:migrate:status
Get-Content -Path 'apps/backend/prisma/migrations/*/migration.sql'
```

After review, deploy manually.

```powershell
pnpm db:migrate:deploy
pnpm db:migrate:status
pnpm db:check
```

Expect the migration status to report an up-to-date schema. The
[diagnostic](../../apps/backend/src/scripts/check-db.ts) checks the result
of `SELECT 1 AS ok` and disconnects in a `finally` block. It prints these
lines only on complete success, with the first line also shown when valid
settings are followed by a connection failure.

```text
Database configuration: valid
PostgreSQL connection: successful
Database query: successful
```

| Script exit | Meaning |
| --- | --- |
| 0 | The configured login connected, returned 1 and disconnected. |
| 1 | Client initialization, connection, query, result validation or cleanup failed. |
| 2 | The runtime configuration was missing or invalid. No connection was attempted. |

**Liveness** asks whether Express is running. Public `GET /api/v1/health`
checks only that. **Readiness** asks whether the service can handle work that
depends on other systems. There is no public database readiness endpoint.
`db:check` can succeed before migrations because it requires no table access.
Use the [RBAC verification queries](../rbac/README.md#verify-the-migration)
to inspect the matrix, assignments and effective privileges separately.

### 4. Stop without losing data

```powershell
pnpm db:down
```

This runs `docker compose stop postgres`. The named `postgres_data` volume
stores PostgreSQL files independently of the running container. Starting
again reuses those files. Keep independent backups of important data.

## Login privileges

On first startup with an empty volume, the image creates the main database
and runs [01-init.sql](../../infrastructure/docker/postgres/01-init.sql).
The script reads passwords from the container environment through psql
and uses quoted SQL literals. Local socket and TCP password authentication
use SCRAM-SHA-256.

| Login | Responsibility and privileges |
| --- | --- |
| `infrapilot_admin` | Bootstrap superuser and database owner. Use only for initialization and maintenance. |
| `infrapilot_migrator` | Owns the `public` schema and migration objects. Can create schemas in the shadow database. Cannot create databases or roles. |
| `infrapilot_app` | Can connect to `infrapilot`, use its schema and read only `id`, `cognito_sub` and `status` on `users` plus the [RBAC](../rbac/README.md) and [resource lookup columns](../resources/README.md). Only scoped audit columns allow inserts and updates after 013B. No schema creation, role management or shadow access. |

The script revokes broad default access from `PUBLIC`, which means every
PostgreSQL login. The lookup needs the subject for its equality filter and
returns ID, status, role names and permission codes. The column grant applies across rows. The backend
must always restrict the query to the verified subject. User timestamps and future columns receive no grant.
Keep the Prisma migration history private to the migration account and admin.
See [PostgreSQL privileges](https://www.postgresql.org/docs/17/ddl-priv.html).

## User table

A relational database organizes data into tables. A row represents one
record. A column names one property shared by all rows. A **primary key**
identifies a row uniquely. A **foreign key** requires a link to a row that
exists in another table. A **constraint** is a rule the database enforces
even if an application makes a mistake.

The [Prisma schema](../../apps/backend/prisma/schema.prisma) maps TypeScript's
`User` model to PostgreSQL's `users` table with `@@map`. Individual
`@map` attributes connect camelCase fields to snake_case columns.

| Prisma | PostgreSQL | Enforced behavior |
| --- | --- | --- |
| `id` | `id` | UUID primary key generated by PostgreSQL with `gen_random_uuid()`. |
| `cognitoSub` | `cognito_sub` | Unique, required text. The migration rejects empty subjects, whitespace and control characters. Preserve case and treat the value as opaque. |
| `status` | `status` | The `user_status` enum allows `ACTIVE` or `DISABLED`. New records default to `DISABLED`. |
| `createdAt` | `created_at` | Required `timestamptz(3)` with a database default of the current time. |
| `updatedAt` | `updated_at` | Same initial default. Prisma updates this value on changes. Direct SQL writers must set it explicitly. |

PostgreSQL stores [timestamp instants in UTC](https://www.postgresql.org/docs/17/datatype-datetime.html)
and displays them in the session time zone. The single configured Cognito
pool makes `cognito_sub` unique here. Supporting multiple pools would require
including the issuer in the identity key. No email, password, hash, JWT or
AWS credential belongs in this model.

## Manual profile provisioning

After deployment, open psql from PowerShell as the local table owner.
Enter the migration password only at the prompt. Use a private terminal.

```powershell
Set-Location -LiteralPath 'D:\infrapilot'
docker compose exec postgres psql -X -h 127.0.0.1 -U infrapilot_migrator -d infrapilot -W -v ON_ERROR_STOP=1
```

Run the following inside psql. Confirm the database and owner. Expect only
three SELECT rows, then false for all four privilege checks. Stop and review
any unexpected permissions.

```sql
SELECT current_database(), current_user;
SELECT column_name, privilege_type FROM information_schema.column_privileges
WHERE table_schema = 'public' AND table_name = 'users' AND grantee = 'infrapilot_app'
ORDER BY column_name;
SELECT has_schema_privilege('infrapilot_app', 'public', 'CREATE') AS can_create,
       has_table_privilege('infrapilot_app', 'public.users', 'DELETE,TRUNCATE') AS can_remove,
       has_any_column_privilege('infrapilot_app', 'public.users', 'INSERT,UPDATE') AS can_write,
       has_any_column_privilege('infrapilot_app', 'public._prisma_migrations', 'SELECT') AS can_read_history;
```

Verify the intended person's identity and the configured pool. An authorized
operator can inspect the existing user's `sub` attribute in that pool or
use the verified `user.id` from the local
[authentication diagnostic](../auth/README.md#future-live-verification).
Never accept an unverified subject from a client. Keep tokens, passwords,
screenshots and network traces out of chat and shell history. Enter only
the exact subject at the psql prompt without surrounding quotes.

```sql
\prompt 'Verified Cognito subject: ' sub
SELECT id, cognito_sub, status, updated_at FROM public.users
WHERE cognito_sub = :'sub';
```

If absent, create a **disabled** profile. A duplicate fails without
changing the existing row. Inspect the returned mapping before proceeding.

```sql
INSERT INTO public.users (cognito_sub, status) VALUES (:'sub', 'DISABLED')
RETURNING id, cognito_sub, status;
```

Only after independent approval, activate that profile.

```sql
UPDATE public.users SET status = 'ACTIVE', updated_at = CURRENT_TIMESTAMP
WHERE cognito_sub = :'sub' AND status = 'DISABLED'
RETURNING id, cognito_sub, status;
```

To revoke application access later, prompt for the verified subject again
and run this separate operation. It leaves the Cognito account unchanged.

```sql
\prompt 'Verified subject to disable: ' sub
UPDATE public.users SET status = 'DISABLED', updated_at = CURRENT_TIMESTAMP
WHERE cognito_sub = :'sub' AND status = 'ACTIVE'
RETURNING id, cognito_sub, status;
```

Each transition should return exactly one row. If none changed, check the
subject and current state. For an authorized local inventory use
`SELECT id, cognito_sub, status, updated_at FROM public.users ORDER BY id;`.
Exit with `\q`. The next profile request checks the current state.

## Prisma workflow

An object-relational mapper (ORM) translates typed code into database queries.
This workspace pins the following backend packages to 7.10.1 for the
supported [Prisma 7 workflow](https://www.prisma.io/docs/orm/release-status).
Prisma 8 changed the schema, client and CLI. Use the workspace commands
to run the pinned version.

- `prisma` supplies the development CLI for validation, generation and migrations.
- `@prisma/client` supplies the runtime for the generated TypeScript client.
- `@prisma/adapter-pg` connects Prisma to PostgreSQL and includes the `pg` driver.
  Node.js 24 loads local settings without an additional dotenv package.

The schema describes the desired shape. `pnpm db:generate` creates disposable
ESM TypeScript under `apps/backend/src/generated/prisma` with `.js` import
paths for NodeNext. Generate after installation and after schema changes,
before backend development, type checking, tests or builds. Generation and
validation require no running database.

The [migration directory](../../apps/backend/prisma/migrations/) holds
reviewable SQL changes and the provider lock file. Commit these with the
schema. PostgreSQL's `_prisma_migrations` table records which migrations were
applied. The initial SQL uses the existing schema, wraps changes in a
transaction and adds a subject constraint that Prisma's model cannot express.

For a future approved schema change, edit the schema, then create and review
a draft in development. Replace `change_name` with a descriptive name.

```powershell
pnpm db:migrate --create-only --name change_name
# Review the new SQL before applying it.
pnpm db:migrate
pnpm db:generate
```

- `db:migrate` runs `prisma migrate dev`. It replays history in the dedicated
  [shadow database](https://www.prisma.io/docs/orm/v7/prisma-migrate/understanding-prisma-migrate/shadow-database)
  to detect drift. [Prisma configuration](../../apps/backend/prisma.config.ts)
  derives `infrapilot_shadow` from the migration URL on the same local server.
  Prisma can rebuild that schema. Never store application data there.
  Decline any reset prompt and investigate the mismatch.
- `db:migrate:deploy` applies pending, reviewed migration files. It does not
  create migrations or require shadow replay. `db:migrate:status` compares
  the files with the history. Never edit an applied migration. Add another
  migration to correct it. Normal startup runs none of these commands.

The [database module](../../apps/backend/src/database/database.client.ts)
constructs a client only on first use. A pool lets queries reuse connections.
Each backend process shares one client with at most five connections, a
five-second connection wait, 30-second idle timeout, eight-second statement
timeout and ten-second client query timeout. Shutdown closes HTTP first and
then disconnects Prisma. The diagnostic has its own short-lived process.

## Verification and troubleshooting

The normal [unit tests](../../apps/backend/tests/database.test.ts) use
controlled diagnostic dependencies, construct a real lazy client without
connecting it and test health on loopback. Run them without PostgreSQL.

```powershell
Set-Location -LiteralPath 'D:\infrapilot'
pnpm db:generate
pnpm typecheck:backend
pnpm build:backend
pnpm test:backend
```

| Symptom | Safe next step |
| --- | --- |
| Docker daemon unavailable | Start Docker Desktop, wait for the Linux engine, then check `docker info` locally. |
| Port already bound | Identify the listener with `Get-NetTCPConnection`. Choose another unused host port and update both URLs and `POSTGRES_PORT`. Leave the container port at 5432. |
| Server starting or unhealthy | Check `pnpm db:status`. Inspect `docker compose logs --tail 40 postgres` privately for initialization errors. Allow time for first boot. |
| Invalid credentials | Compare login, password encoding, host port and database name with the original setup. Check for shell overrides. A healthy container alone does not verify authentication. |
| Missing Prisma Client or generated imports | Run `pnpm install`, then `pnpm db:generate` before rebuilding. |
| Missing table or pending migrations | Review `pnpm db:migrate:status`, confirm the target, then run `pnpm db:migrate:deploy` for reviewed SQL. |
| Migration permission denied | Check the migration URL, schema ownership and shadow privileges against the initialization script. Keep admin credentials out of Prisma. Never elevate the runtime login. |
| Existing volume uses older credentials | Initialization scripts run only on an empty volume. Editing the Compose file or restarting does not rotate saved passwords. Back up important data and have the owner correct the affected login or grants. |

For a deliberate local password rotation, an authorized owner can connect
with the current admin password and use psql's interactive password prompt.
Run `docker compose exec postgres psql -U infrapilot_admin -d infrapilot -W`.
Inside psql, use `\password infrapilot_app` for the runtime login, then
`\q`. Update both corresponding local settings and restart the affected
processes. Avoid deleting volumes or resetting databases to resolve a mismatch.

### Optional integration check

This is separate from `pnpm test:backend`. Use a **disposable, isolated**
PostgreSQL 17 test server with an empty `infrapilot_test` database and
non-superuser `infrapilot_test` login. Never use the normal Compose database,
its shadow database or an AWS endpoint. The following example assumes a
separate test server on loopback port 55432, psql on the host and a test
administrator named `test_owner`. The test owner must have already created
that database and login. On this separate cluster a test administrator with
CREATEROLE must first create a placeholder `infrapilot_app` role with NOLOGIN
for the grant migration. Never create or change that role on the normal
cluster for a test. Apply all seven migrations in order as the table owner.
The separate test login reads all columns only for the mapping aggregate.

```powershell
Set-Location -LiteralPath 'D:\infrapilot'
psql -h 127.0.0.1 -p 55432 -U test_owner -d infrapilot_test -W -v ON_ERROR_STOP=1 -c 'CREATE ROLE infrapilot_app NOLOGIN;'
psql -h 127.0.0.1 -p 55432 -U test_owner -d infrapilot_test -W -v ON_ERROR_STOP=1 -f apps/backend/prisma/migrations/20261224000000_create_users/migration.sql
psql -h 127.0.0.1 -p 55432 -U test_owner -d infrapilot_test -W -v ON_ERROR_STOP=1 -f apps/backend/prisma/migrations/20261225000000_grant_user_lookup/migration.sql
psql -h 127.0.0.1 -p 55432 -U test_owner -d infrapilot_test -W -v ON_ERROR_STOP=1 -f apps/backend/prisma/migrations/20261225010000_create_rbac/migration.sql
psql -h 127.0.0.1 -p 55432 -U test_owner -d infrapilot_test -W -v ON_ERROR_STOP=1 -f apps/backend/prisma/migrations/20261225020000_grant_rbac_lookup/migration.sql
psql -h 127.0.0.1 -p 55432 -U test_owner -d infrapilot_test -W -v ON_ERROR_STOP=1 -f apps/backend/prisma/migrations/20261225030000_create_resource_assignments/migration.sql
psql -h 127.0.0.1 -p 55432 -U test_owner -d infrapilot_test -W -v ON_ERROR_STOP=1 -f apps/backend/prisma/migrations/20261226010000_create_audit_operations/migration.sql
psql -h 127.0.0.1 -p 55432 -U test_owner -d infrapilot_test -W -v ON_ERROR_STOP=1 -f apps/backend/prisma/migrations/20261226020000_grant_audit_operations/migration.sql
psql -h 127.0.0.1 -p 55432 -U test_owner -d infrapilot_test -W -v ON_ERROR_STOP=1 -c 'GRANT USAGE ON SCHEMA public TO infrapilot_test; GRANT SELECT ON public.users TO infrapilot_test;'
```

In a fresh PowerShell session, enter only the isolated login's password at
the hidden prompt. The test command does not load application environment files.

```powershell
Set-Location -LiteralPath 'D:\infrapilot'
$login = [PSCredential]::new('infrapilot_test', (Read-Host 'Test password' -AsSecureString))
try {
    $encoded = [Uri]::EscapeDataString($login.GetNetworkCredential().Password)
    $env:TEST_DATABASE_URL = "postgresql://infrapilot_test:$encoded@127.0.0.1:55432/infrapilot_test"
    pnpm db:test:integration
} finally {
    Remove-Item -LiteralPath Env:TEST_DATABASE_URL -ErrorAction SilentlyContinue
    Remove-Variable -Name encoded,login -ErrorAction SilentlyContinue
}
```

The [integration test](../../apps/backend/tests/database.integration.ts)
validates the target before connecting, checks the connected database and
role, and exercises the mapped columns through a Prisma aggregate. It never
creates, resets, seeds or deletes a database. This check covers real driver
and schema compatibility. It does not test the normal application's credentials.

## Current and proposed data model

Users, RBAC, managed resources and individual assignments are defined in Prisma.
The schema also defines `audit_operations` for mutable operation summaries.
Separate append-only audit events remain a proposal.

```mermaid
erDiagram
    users ||--o{ user_roles : holds
    roles ||--o{ user_roles : groups
    roles ||--o{ role_permissions : includes
    permissions ||--o{ role_permissions : grants
    users ||--o{ user_resource_assignments : receives
    managed_resources ||--o{ user_resource_assignments : scopes
    users ||--o{ audit_operations : requests
    managed_resources ||--o{ audit_operations : undergoes
    users |o--o{ audit_logs : triggers
    managed_resources |o--o{ audit_logs : concerns
    audit_operations |o--o{ audit_logs : generates
```

Read `||` as exactly one, `|o` as zero or one on the left, and `o{` as zero
or more on the right. One user can request many operations. Each operation
has one requesting user and one target resource.

| Table | Keys and purpose |
| --- | --- |
| `users` | UUID primary key `id`. Unique `cognito_sub` links a profile to the configured Cognito pool. |
| `roles`, `permissions` | Each has a UUID primary key `id`. Role `name` and permission `code` are unique. |
| `user_roles` | Primary key `(user_id, role_id)` links users and roles. |
| `role_permissions` | Primary key `(role_id, permission_id)` links roles and permissions. |
| `managed_resources` | UUID primary key `id`. Require a unique combination of `(aws_account_id, region, resource_type, aws_resource_id)`. |
| `user_resource_assignments` | Primary key `(user_id, resource_id)` links users and resources. |
| `audit_operations` | UUID primary key `id`. Restrictive actor and composite resource references. Unique request ID, actor-scoped idempotency and one unresolved operation per resource. |
| `audit_logs` | UUID primary key `id`. Record time, action and outcome. Optional foreign keys `user_id`, `resource_id` and `operation_id` allow a denial to be recorded even when a profile or target is unknown. |

The three tables with paired keys are **junction tables**. They model
many-to-many relationships. A user may have several roles and a role may
belong to several users. Each column in the pair is a foreign key to its
parent's `id`. This preserves **referential integrity** by preventing links
to missing rows. The paired primary key prevents duplicate links.

**Resource identity.** Use a stable AWS identifier for each resource.
Names can repeat across accounts and regions. A replacement resource
must never inherit access because it reused a name. AWS remains the
source of truth for current infrastructure state.

**Indexes.** PostgreSQL [indexes primary and unique keys](https://www.postgresql.org/docs/17/ddl-constraints.html)
automatically. The RBAC junction tables also index `user_roles(role_id)` and
`role_permissions(permission_id)` for reverse lookups. For future history queries,
index the actor or resource followed by the event time, and index
`audit_logs(operation_id)` to trace one operation.

**Retention.** Disable users and retire resources when access ends. Remove
obsolete assignments explicitly. Restrict deletion of referenced records
so that removing a profile cannot erase audit or operation history.
Keep audit events append-only and define retention and archival periods
before collecting them. Exclude tokens, credentials and raw request bodies.

## Production considerations

These settings are for a local workstation. People with access to Docker
or local environment files can read the secrets. Avoid sharing container
inspection output, resolved Compose configuration, Prisma debug traces or
connection strings. Keep query logging disabled. Ensure the Docker engine
is current and keep the database bound to loopback.

A production design needs its own review of private network access, TLS
with certificate verification, managed secrets and rotation, separate
migration and runtime identities, restricted deployment jobs, pool budgets
across replicas, monitored backups and tested restoration. Keep development
shadow operations out of production. Review each additional runtime grant
and enforce role and resource checks before exposing infrastructure data.
