# Individual resource access

An ACTIVE user needs both the service read permission and a direct assignment
to the exact AWS resource. This includes ADMIN. The two independent checks
let an operator lose access to one instance without changing their role.
Revoking a role or disabling a profile leaves assignments in place. Review
them before reactivation.

`users` and `managed_resources` are linked by `user_resource_assignments`.
Each user/resource pair is unique. The reverse index supports reviews for one
resource. Restrictive foreign keys require explicit unlinking. Only identities
and timestamps are stored. Nothing synchronizes inventory or registers
discovered instances. AWS provides current names, tags, states and configuration.

The unique key combines account, region, type and stable ID. This deployment
accepts twelve account digits, us-west-2, EC2 instance IDs with 8 or 17 lowercase
hex digits, and RDS IDs with `db-` and 26 uppercase letters or digits.
These are local allowlists. Review both validators before expanding support.
AWS documents [DbiResourceId](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DBInstance.html)
as immutable within a region. Renaming a database changes the display identifier
and may change its ARN. Reusing the name for another database never transfers
the grant. A missing stable ID excludes the record.

## Read-only list endpoints

1. Use `requireAuth`, `requireApplicationUser` and `requirePermission` in order.
   Require `ec2:read` for EC2 or `rds:read` for RDS. Choose the service in
   backend code. Never take identity, scope or permissions from client input.
2. Construct `createAssignmentLookup(database.getClient, config)` with the
   server's enabled AWS configuration. Pass `req.applicationUser` and the
   service type. The parameterized query checks ACTIVE again and reads the
   scoped assignments in one snapshot. Map null to 403 and
   `AssignmentLookupUnavailable` to a generic 503. For [] return an empty
   list without calling AWS. Never cache decisions across requests.
3. Use the existing STS-verified discovery service with the same configuration
   and region-bound clients. Pass only its eligible DTOs to
   `filterAssigned(config, assignments, discovered)`. Discovery enforces
   service-specific rules. The filter rechecks tags and scope and matches
   IDs by type. Neither a tag nor an assignment alone grants access.
   Current development tags exclude production even with an assignment.
4. Project an allowlisted public response **after filtering**. Never serialize
   internal DTOs, raw tag maps, credentials, account IDs,
   unfiltered counts or AWS pagination tokens. Paginate only authorized results.
   Use no-store and sanitized errors. The [public contract](../api/README.md)
   includes the EC2 private IP only for authorized readers.

A role may change between the permission and assignment queries. An assignment,
profile or AWS tag may change during discovery. The next request reads fresh
data. For disruptive operations, recheck status, permission and
assignment together, then verify the target identity, tags and live state
immediately before acting. Require confirmation, concurrency controls,
idempotency and durable auditing. PostgreSQL cannot lock AWS state.

## Inventory capabilities

Only assigned STS-verified development targets enter the [capability check](../api/README.md#lifecycle-capabilities).
The active profile and fresh assignment query must agree on service read
and exact ADMIN or OPERATOR action grants. Both execution and the service
observer must be configured. Targeted inspection repeats EC2 state, EBS,
management and stop protection checks or RDS standalone Single-AZ PostgreSQL
checks. RDS name resolution must return the same immutable DbiResourceId.
A failed capability check cannot grant an action or expand inventory.

## EC2 lifecycle authorization
The [EC2 POST routes](../api/README.md#ec2-lifecycle) select the action in
server code. Require an authenticated ACTIVE user, exact start, stop or reboot
permission, ADMIN or OPERATOR membership, confirmation and the separate
execution switch. Read permission never authorizes a write. The
[audit repository](../../apps/backend/src/modules/audit/audit.repository.ts)
joins the actor, assignments, managed identity and RBAC rows for the exact
configured account, region, EC2 type and instance ID. Absence of an assignment
returns a non-disclosing 404 before discovery. No ADMIN bypass exists.

Recheck the grant for creation and claim. After claim, repeat the
[targeted AWS checks](../aws/README.md#ec2-lifecycle-prerequisites) and repeat
the database query, matching the claimed actor, action and registration.
A dashboard result or stored role snapshot cannot authorize a command.
A tag, role, assignment or state change can still race with dispatch.
Require independent least-privilege IAM restrictions. Review the
[recovery procedure](../audit/README.md#ec2-completion-and-recovery)
before considering live testing.

## Internal EC2 observation

The [observer](../../apps/backend/src/modules/resources/ec2.reconciliation.service.ts)
reads persisted accepted Start and Stop operations through the original
managed resource registration. It has no HTTP entry point, user identity,
assignment override or mutation capability. Revoking an assignment blocks
future user requests and receipt retrieval. It does not erase the historical
actor or prevent observation of an already accepted operation. Changes to
the required AWS tags prevent success. Neither inventory refresh nor a
frontend state change can release the PostgreSQL reservation.

## RDS lifecycle authorization

The [RDS service](../../apps/backend/src/modules/resources/rds.lifecycle.service.ts)
requires an authenticated ACTIVE ADMIN or OPERATOR with the exact action
permission. A validated DBInstanceIdentifier selects a single AWS lookup.
Before returning state details, a receipt or authorizing execution, the
service verifies the [immutable DbiResourceId](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DBInstance.html)
against the exact account, region, RDS registration and current individual
assignment. The name and ARN alone grant nothing. A replacement with the old
name needs its own registration and assignment. No ADMIN bypass exists.

A new operation requires the correct source state. After claim, repeat
STS, targeted describe, configuration, tags and state checks. Require the
same immutable ID and recheck the current ACTIVE actor, grant and assigned
registration before dispatch. The name, ARN and immutable ID must agree in
the acknowledgement too. Read-only inventory and reconciliation observations
cannot supply the named dispatch target.

AWS mutations take a mutable database name. A rename or replacement between
the last check and execution can still redirect a request. An inconsistent
response is uncertain and cannot undo any effects. Restrict external changes
and independently enforce IAM. The [observer](../audit/README.md#rds-completion-and-recovery)
follows the original identity across renames without acting as the user.

## Manual migration and privilege review

Owner only. Review the local target and all pending SQL first. Starting at
011B expect only [012A](../../apps/backend/prisma/migrations/20261225030000_create_resource_assignments/migration.sql). Deploy applies all pending files.

```powershell
pnpm db:migrate:status
Get-Content apps/backend/prisma/migrations/20261225030000_create_resource_assignments/migration.sql
# Only after review and approval
pnpm db:migrate:deploy
pnpm db:migrate:status
docker compose exec postgres psql -X -h 127.0.0.1 -U infrapilot_migrator -d infrapilot -W -v ON_ERROR_STOP=1
```

In psql verify the local database and migration owner. Expect two empty
tables initially. Check seven new SELECT columns (18 total across application
tables given the 011B baseline). No timestamps, whole-table SELECT, writes,
schema creation or migration history access are needed.

```sql
SELECT current_database(), current_user;
SELECT count(*) FROM public.managed_resources;
SELECT count(*) FROM public.user_resource_assignments;
SELECT table_name, column_name, privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public' AND grantee = 'infrapilot_app'
ORDER BY table_name, column_name;
SELECT t, has_table_privilege('infrapilot_app', t, 'SELECT,DELETE,TRUNCATE,TRIGGER,MAINTAIN') AS broad,
       has_any_column_privilege('infrapilot_app', t, 'INSERT,UPDATE,REFERENCES') AS writable
FROM (VALUES ('public.managed_resources'), ('public.user_resource_assignments'),
             ('public._prisma_migrations')) AS tables(t);
SELECT has_schema_privilege('infrapilot_app','public','CREATE') AS can_create,
       has_any_column_privilege('infrapilot_app','public._prisma_migrations','SELECT') AS history;
```

Expect all flags false. The runtime may read `id`, `aws_account_id`, `region`,
`resource_type` and `aws_resource_id` on managed resources and only `user_id`
and `resource_id` on links. Column grants apply across rows. The repository
must always scope the query. Offline SQL inspection cannot prove PostgreSQL
constraint or privilege enforcement.

## Verify existing resources

Only an authorized owner should run the following read-only commands after
[profile and IAM review](../aws/README.md). Keep output private. First compare
Account and the assumed-role ARN with independent approval. Stop on mismatch.

```powershell
aws sts get-caller-identity --profile infrapilot-dev --region us-west-2
```

Inspect only the intended targets. Replace both placeholders first.

```powershell
aws ec2 describe-instances --profile infrapilot-dev --region us-west-2 --instance-ids '<instance-id>' --query 'Reservations[].{Owner:OwnerId,Instances:Instances[].{ID:InstanceId,State:State,Tags:Tags}}'
aws rds describe-db-instances --profile infrapilot-dev --region us-west-2 --db-instance-identifier '<current-db-name>' --query 'DBInstances[].{ID:DbiResourceId,ARN:DBInstanceArn,Engine:Engine,State:DBInstanceStatus,Tags:TagList,Cluster:DBClusterIdentifier,Source:ReadReplicaSourceDBInstanceIdentifier,ClusterSource:ReadReplicaSourceDBClusterIdentifier,Mode:ReplicaMode,Info:StatusInfos,Replicas:ReadReplicaDBInstanceIdentifiers,ReplicaClusters:ReadReplicaDBClusterIdentifiers}'
```

Verify owner, region, ARN and both exact tags `ManagedBy=InfraPilot` and
`Environment=Development`. Reject missing or duplicate tags, terminated EC2,
deleted RDS, unsupported engines, cluster members, replicas and replica
sources. Apply the full [discovery rules](../aws/README.md). Copy only
the stable ID. Stop if the target or eligibility is uncertain.

## Register one verified identity

In the migration owner psql session set these variables locally. For EC2 use
the first pair. For RDS use the commented pair instead. Run separately for
each explicitly approved resource. Never commit substituted values.

```sql
\set account '<verified-account-id>'
\set region 'us-west-2'
\set kind 'EC2'
\set stable '<actual-ec2-instance-id>'
-- \set kind 'RDS'
-- \set stable '<actual-rds-dbi-resource-id>'
\set app_user '<verified-internal-user-uuid>'

INSERT INTO public.managed_resources (aws_account_id, region, resource_type, aws_resource_id)
VALUES (:'account', :'region', :'kind', :'stable')
ON CONFLICT (aws_account_id, region, resource_type, aws_resource_id) DO NOTHING;

SELECT id AS target_id FROM public.managed_resources
WHERE aws_account_id = :'account' AND region = :'region'
  AND resource_type = :'kind' AND aws_resource_id = :'stable'
\gset
SELECT id, status FROM public.users WHERE id = :'app_user'::uuid;
```

Confirm one ACTIVE profile against the independently verified internal UUID.
Registration by itself grants nobody access.

## Assign and verify

After approval, use the same session and unchanged variables. Review the
returned row before committing. If anything differs, use `ROLLBACK`.

```sql
BEGIN;
INSERT INTO public.user_resource_assignments (user_id, resource_id)
SELECT u.id, r.id FROM public.users u CROSS JOIN public.managed_resources r
WHERE u.id = :'app_user'::uuid AND u.status = 'ACTIVE'
  AND r.id = :'target_id'::uuid AND r.aws_account_id = :'account'
  AND r.region = :'region' AND r.resource_type = :'kind' AND r.aws_resource_id = :'stable'
ON CONFLICT (user_id, resource_id) DO NOTHING;

SELECT a.user_id, u.status, r.id, r.aws_account_id, r.region, r.resource_type,
       r.aws_resource_id, a.assigned_at
FROM public.user_resource_assignments a
JOIN public.users u ON u.id = a.user_id
JOIN public.managed_resources r ON r.id = a.resource_id
WHERE a.user_id = :'app_user'::uuid AND a.resource_id = :'target_id'::uuid;
```

Run `COMMIT;` only after confirming the exact pair. Repeat the SELECT after commit.
This procedure makes no role changes.

## Revoke a single assignment

For a separately approved revocation, set the verified variables again and
repeat the target lookup without running either INSERT. Verify the pair first.
Revocation also works for disabled users.

```sql
BEGIN;
DELETE FROM public.user_resource_assignments a
USING public.managed_resources r
WHERE a.user_id = :'app_user'::uuid AND a.resource_id = :'target_id'::uuid
  AND r.id = a.resource_id AND r.aws_account_id = :'account' AND r.region = :'region'
  AND r.resource_type = :'kind' AND r.aws_resource_id = :'stable'
RETURNING a.user_id, a.resource_id;
```

Check the returned pair before `COMMIT;` or use `ROLLBACK;` on mismatch.
Repeat the verification SELECT and expect zero rows. The registration and
AWS resource remain intact.
