# Application roles and permissions

Task 011A supplies the [Prisma models](../../apps/backend/prisma/schema.prisma)
and [transactional migration](../../apps/backend/prisma/migrations/20261225010000_create_rbac/migration.sql). Deployment is manual.

## Request authorization

Cognito authenticates the subject. PostgreSQL determines application access.
Run `requireAuth(config)`, then `requireApplicationUser(lookup)`, then
`requirePermission("ec2:stop")` for a route that requires that action.
The profile endpoint uses only the first two and returns
[the caller's profile](../auth/README.md#application-profile-access) with no-store caching.

A single parameterized Prisma query joins the verified subject to all four
RBAC tables. One statement gives one snapshot without a separate transaction.
Left joins preserve profiles without roles. The resolver validates every role
and code, unions explicit grants and sorts both deduplicated arrays. ADMIN
has no bypass. Browser claims cannot add grants. Only the current request
holds the result, so the next request sees committed changes. A change during
a request does not invalidate an already-read snapshot.

Missing or invalid authentication returns 401. Missing or disabled profiles,
unknown catalog entries and absent or unknown required permissions return 403.
Database failures return 503. Structured logs record decisions with a hashed
actor and omit credentials and database details. Both [resource APIs](../api/README.md) also require direct assignments.


## Access boundaries

Cognito authenticates the caller. The [profile check](../auth/README.md#application-profile-access)
still requires an ACTIVE user for dashboard entry. A user with no assignments
has **zero RBAC permissions**, including an ACTIVE user. A DISABLED user
cannot enter even if assignments exist in the future. There is no default
role, first-user exception or automatic administrator.

Application roles describe which actions a person may request. They are
independent of PostgreSQL logins and AWS IAM roles. IAM limits the AWS calls
available to backend credentials. An application permission neither changes
IAM nor identifies a permitted target. Even ADMIN needs separate resource
authorization and production safeguards. No lifecycle API is added here.

## Relationships and assignment strategy

```text
users.id ── user_roles(user_id, role_id) ── roles.id
roles.id ── role_permissions(role_id, permission_id) ── permissions.id
```

Each junction uses the pair as its primary key. This prevents duplicate
links and supports forward lookups. A second index on the trailing column
supports reverse lookups and foreign key checks. All four foreign keys use
[RESTRICT](https://www.postgresql.org/docs/17/ddl-constraints.html) on delete
and update. A referenced parent cannot be deleted or its ID changed while
links exist. This avoids silently cascading changes but requires explicit
link removal before retiring a parent. Disabling a profile changes only its
status. Future reactivation should include a review of any retained roles.

Only a separately authorized, audited workflow should ever assign roles,
using the verified internal user UUID and a reviewed role ID. The migration
leaves `user_roles` empty. Never infer an assignment from email, Cognito
groups, headers or browser input. No assignment mechanism ships in 011A.

## Permission matrix

| Permission | ADMIN | OPERATOR | VIEWER |
| --- | :---: | :---: | :---: |
| `ec2:read` | Yes | Yes | Yes |
| `ec2:start` | Yes | Yes | — |
| `ec2:stop` | Yes | Yes | — |
| `ec2:reboot` | Yes | Yes | — |
| `rds:read` | Yes | Yes | Yes |
| `rds:start` | Yes | Yes | — |
| `rds:stop` | Yes | Yes | — |
| `rds:reboot` | Yes | Yes | — |
| `metrics:read` | Yes | Yes | Yes |
| `users:read` | Yes | — | — |
| `users:manage` | Yes | — | — |
| `roles:assign` | Yes | — | — |
| `resources:assign` | Yes | — | — |
| **Total** | **13** | **9** | **3** |

Each built-in row has a fixed UUID across deployments. The schema retains
`gen_random_uuid()` defaults for future records. Unique names and codes
provide stable lookup keys. SQL checks enforce uppercase role names and
lowercase `resource:action` codes. Resources start with a letter and can
then contain letters or digits. Actions use letters only. Treat these keys as permanent identifiers.
Change the catalog only through a reviewed follow-up migration.

The migration lists all 25 pairs by name and code so reviewers can inspect
them without decoding UUIDs. The left joins preserve unmatched input, making
a typo fail a required ID constraint. Duplicates also abort the transaction.
There is no wildcard or implicit inheritance. Adding a permission later
does not give it to ADMIN automatically. Termination and deletion are excluded.

## Least privilege and next steps

The bootstrap owner `infrapilot_admin` remains separate from the migration
owner `infrapilot_migrator`. The separate
[011B migration](../../apps/backend/prisma/migrations/20261225020000_grant_rbac_lookup/migration.sql)
preserves profile access and grants infrapilot_app SELECT on these columns.

| Table | Read columns |
| --- | --- |
| `user_roles` | `user_id`, `role_id` |
| `role_permissions` | `role_id`, `permission_id` |
| `permissions` | `id`, `code` |
| `roles` | `id`, `name` |

Keep writes and schema creation unavailable. Future backend enforcement
must check active status, action and specific resource on every protected
request and deny missing or failed lookups. [Individual assignments](../resources/README.md) complement RBAC.
Role administration, production safeguards and durable audit records remain separate work.

## Recover the failed 011A deployment

The original `permissions_code_check` used `^[a-z]+:[a-z]+$`. It rejected
the digit in `ec2:read` during the permission insert. The corrected pattern
is `^[a-z][a-z0-9]*:[a-z]+$`. Only this failed, never-applied migration
was corrected. Never edit a successfully deployed migration.

The error aborted the migration's explicit transaction before COMMIT.
PostgreSQL rolled back the new tables, indexes and seed data. Prisma
retained a separate failed history entry. The reported local state has
only `users` and `_prisma_migrations`, with the existing profile still ACTIVE.

**Manual recovery after review only.** Skip this section on a fresh database.
Confirm the intended local database and migration owner using the psql
command under [Verify the migration](#verify-the-migration). Check the
history and schema before changing migration history.

```sql
SELECT current_database(), current_user;
SELECT finished_at, rolled_back_at, applied_steps_count
FROM public._prisma_migrations
WHERE migration_name = '20261225010000_create_rbac';
SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;
SELECT status, count(*) FROM public.users GROUP BY status;
```

Proceed only for the reported failure with one matching row, both timestamps
NULL, zero applied steps, no RBAC tables and the expected profile counts.
Stop for any discrepancy or prior successful deployment. Exit psql with
`\q`. Review the corrected SQL and all pending migrations first.

From PowerShell, the owner can then follow
[Prisma's failed migration recovery procedure](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/patching-and-hotfixing).
The following command records the rollback in Prisma history. It does
not undo SQL or install the corrected schema.

```powershell
Set-Location -LiteralPath 'D:\infrapilot'
pnpm --filter @infrapilot/backend exec prisma migrate resolve --rolled-back 20261225010000_create_rbac
```

Stop if resolution fails. Otherwise follow the deployment and verification
steps below. Expect the original attempt to have a rollback timestamp
and a new successful attempt to have a completion timestamp. Never mark
the failed attempt as applied, edit history directly or reset the database.

## Verify the migration

From Windows PowerShell, review the local target and every pending file.
The files below cover RBAC only. After 011B also review the [012A migration](../resources/README.md).
A pending status may exit with code 1. Stop for an unexpected target or history.

```powershell
Set-Location -LiteralPath 'D:\infrapilot'
pnpm db:status
pnpm db:migrate:status
Get-Content -LiteralPath 'apps/backend/prisma/migrations/20261225010000_create_rbac/migration.sql'
Get-Content -LiteralPath 'apps/backend/prisma/migrations/20261225020000_grant_rbac_lookup/migration.sql'
```

Use the [local database setup](../database/README.md) and the migration
owner. To compare profile counts, run the users query below before and
after deployment while other writers are idle. After approval only, run
the following manually. Deploy applies **all** pending migrations.

```powershell
pnpm db:migrate:deploy
pnpm db:migrate:status
pnpm db:check
```

Expect up-to-date history. The connection check alone cannot verify RBAC.
Open psql from the repository root and enter the owner password at the prompt.

```powershell
docker compose exec postgres psql -X -h 127.0.0.1 -U infrapilot_migrator -d infrapilot -W -v ON_ERROR_STOP=1
```

Run these read-only queries inside psql. Expect unchanged profile counts,
3 roles, 13 permissions, 25 links and 0 user assignments on initial deployment.
Compare the sorted code lists with the matrix above.

```sql
SELECT current_database(), current_user;
SELECT status, count(*) FROM public.users GROUP BY status ORDER BY status;

SELECT (SELECT count(*) FROM public.roles) AS roles,
       (SELECT count(*) FROM public.permissions) AS permissions,
       (SELECT count(*) FROM public.role_permissions) AS links,
       (SELECT count(*) FROM public.user_roles) AS assignments;

SELECT r.name, count(p.id), array_agg(p.code ORDER BY p.code) AS codes
FROM public.roles r
LEFT JOIN public.role_permissions rp ON rp.role_id = r.id
LEFT JOIN public.permissions p ON p.id = rp.permission_id
GROUP BY r.name ORDER BY r.name;

SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid IN ('public.user_roles'::regclass, 'public.role_permissions'::regclass)
  AND contype IN ('p', 'f')
ORDER BY conname;
```

Expect two composite primary keys and four restrictive foreign keys. After 011B
expect eight SELECT rows matching the table above. Only can_read should be
true for the four RBAC tables. All history flags should remain false. Recheck the [three existing user
column grants](../database/README.md#manual-profile-provisioning) as well.
Exit with `\q`.

```sql
SELECT table_name, column_name, privilege_type
FROM information_schema.column_privileges
WHERE grantee = 'infrapilot_app' AND table_schema = 'public'
  AND table_name IN ('roles','permissions','user_roles','role_permissions')
ORDER BY table_name, column_name;

SELECT target,
       has_table_privilege('infrapilot_app', target, 'SELECT') AS whole_table_read,
       has_any_column_privilege('infrapilot_app', target, 'SELECT') AS can_read,
       has_any_column_privilege('infrapilot_app', target, 'INSERT,UPDATE,REFERENCES') AS can_write_or_reference,
       has_table_privilege('infrapilot_app', target, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN') AS other_access
FROM (VALUES ('public.roles'), ('public.permissions'), ('public.user_roles'),
             ('public.role_permissions'), ('public._prisma_migrations')) AS tables(target);
```

With a verified token, request GET /api/v1/users/me twice for an active
unassigned user. Expect 200, Cache-Control: no-store and two empty arrays.
Without a token expect 401. An existing disabled profile should return 403.
No role assignment is needed.

## Test boundaries

Offline middleware tests use a local Express app, test signing keys and
mocked database results. They cannot establish PostgreSQL privilege enforcement.

`pnpm test:backend` includes [offline catalog tests](../../apps/backend/tests/rbac.test.ts)
that compare the SQL literals against independent allowlists. They also
extract the permission CHECK pattern from the migration and exercise it
with JavaScript RegExp against all 13 seeds and invalid examples. These tests
do not execute SQL or establish that PostgreSQL enforces the constraints.
Use a [disposable PostgreSQL 17 cluster](../database/README.md#optional-integration-check)
for migration replay. The existing integration command checks the User
model only. On the disposable cluster, inspect the matrix and constraints
as the test owner. Direct SQL replay has no Prisma history table, so omit
that target there. Separately test duplicate names, codes and links,
missing foreign keys and restricted parent changes using synthetic records
in isolated transactions. Never use the development or shadow database
for those negative tests.
