# Infrastructure operation records

Task 013A prepares PostgreSQL 17 for authorized EC2 and RDS operations.
The [Prisma model](../../apps/backend/prisma/schema.prisma) and
[complete migration](../../apps/backend/prisma/migrations/20261226010000_create_audit_operations/migration.sql)
define one mutable summary per logical request. Task 013B adds an
internal service and [column grants](../../apps/backend/prisma/migrations/20261226020000_grant_audit_operations/migration.sql).
Task 014H reads actor-owned receipts and gates Start and Stop on fresh
capabilities. EC2 and RDS share the execution switch, disabled by default.
Each service has its own opt-in Start and Stop observer.

## Task 014F.1 capability integration

Run tests/resource.capabilities.integration.ts only on a fresh isolated 17
cluster using the approved Task 014F.1 packet. Use loopback port 55432,
the seven checksum-checked SQL migrations and the restricted infrapilot_test
login inheriting infrapilot_app. Seed two assigned operators, an unassigned
administrator and two targets per service. Start with no audit records.
The run-specific AUDIT_TEST_CLUSTER marker must match the server cluster_name.
Use TEST_DATABASE_URL and DISPOSABLE_AUDIT_TEST=true in a disposable process.
Keep AWS, execution and both observers disabled. Only synthetic discovery
responses enter these tests. Record the results before guarded teardown.
Never run them against a cluster shared with the other integration suites.

## Inventory reservations

The [inventory query](../../apps/backend/src/modules/resources/resource.capabilities.ts)
checks REQUESTED, IN_PROGRESS, ACCEPTED and UNKNOWN across actors by managed
resource UUID. Existing SELECT grants on managed_resource_id and status suffice.
Only a nullable busy indicator leaves the audit boundary. SUCCEEDED and FAILED
release the slot. The partial unique index still arbitrates concurrent writes
after this advisory read. The [receipt lookup](../api/README.md#operation-status-and-recovery)
uses one parameterized SELECT per request. The composite foreign key ties
audit rows to the registered identity. Current profile, actor ownership,
assignment and RBAC are checked together. Existing audit SELECT grants on
request_id, actor_user_id, managed_resource_id, action, status and updated_at
suffice. The API exposes no role snapshot, provider error or idempotency key.
The separate operations.integration.ts suite requires a fresh Task 014G
disposable cluster with five synthetic receipts and restricted grants.
It passed on PostgreSQL 17 with all seven existing migrations. The frontend
reads these records through the authenticated API only. A browser timeout,
a missing response or a paused poll never updates audit status or releases
a reservation. UNKNOWN requires investigation even when inventory looks idle.

## Relationships and history
```mermaid
erDiagram
    users ||--o{ audit_operations : requests
    managed_resources ||--o{ audit_operations : targets
    users ||--o{ user_resource_assignments : receives
    managed_resources ||--o{ user_resource_assignments : scopes
```

Both audit references restrict deletion and key updates. The composite
foreign key requires the registered UUID, account, region, type and stable
AWS ID to match **one row**. Independent foreign keys could match different
rows. PostgreSQL needs an additional unique index on that exact combination.
The original natural identity key still prohibits duplicate registrations.
Retire registrations instead of repointing them to replacement resources.

Role membership and resource assignments can change independently of history.
Removing an assignment does not remove the record. An RDS rename does not
change its stable ID. Keep the original role set and optional display name
even if either changes later. Use internal user UUIDs for consistent actor
correlation. Keep an authenticated profile bound to the same person.

## Field contract

| Prisma fields | Meaning and source |
| --- | --- |
| `id`, `requestId` | Separate database-generated UUIDs for row identity and unique server correlation. Never accept either from a browser. |
| `idempotencyKey` | Required client-generated random UUIDv4 per intent. Validate at the API boundary. Unique per actor across all actions and targets. |
| `actorUserId`, `actorRoleSnapshot` | Verified internal UUID and sorted, distinct, nonempty array from the PostgreSQL profile. The database accepts the seven current nonempty role combinations. Review the check when adding roles. Role snapshots never authorize a request. |
| `managedResourceId`, `awsAccountId`, `region`, `resourceType`, `awsResourceId` | Registration UUID and verified 12-digit account, us-west-2, EC2 or RDS and stable identity. EC2 uses InstanceId. RDS uses DbiResourceId. The display identifier is unsuitable for authorization. |
| `resourceNameSnapshot`, `environmentSnapshot` | Optional safe display label up to 256 characters and verified Development environment up to 32. Omit unsafe labels. |
| `action`, `status` | Service-specific intent and current outcome, defined below. |
| `previousState`, `observedState` | Optional AWS state before processing and most recent verified observation, up to 64 characters each. |
| `awsRequestId` | Optional provider request identifier up to 128 characters. Separate from the server correlation UUID. |
| `errorCode`, `errorMessage` | Optional application code up to 64 characters and a controlled, single-line message up to 512. A message requires a code. |
| `requestedAt`, `updatedAt` | Creation and most recent summary write, initially database time. Prisma provides @updatedAt on updates. Direct SQL must set updated_at explicitly. |
| `processingStartedAt`, `acceptedAt`, `completedAt` | Optional trusted milestones for claim, AWS acknowledgement and definitive outcome. All timestamps are TIMESTAMPTZ(3). |

Use trusted backend or database time. Keep clocks consistent and use a single
time source per write. Future code must preserve the initial timestamps and
advance updated_at on every change. SQL checks bound milestones between
request and update and order them when present. They validate a row, not
the transition from its old value.

## Intent and outcome

The only actions are `EC2_START`, `EC2_STOP`, `EC2_REBOOT`, `RDS_START`,
`RDS_STOP` and `RDS_REBOOT`. Each must match the resource type.

| Status | Meaning | Required milestones after request |
| --- | --- | --- |
| REQUESTED | Committed before contacting AWS. | None permitted |
| IN_PROGRESS | Backend has claimed the request. | Processing start |
| ACCEPTED | AWS acknowledged the request. Completion remains unverified. | Processing start and acceptance |
| SUCCEEDED | Operation-specific completion was verified. | Processing start and completion |
| FAILED | Definitive failure, including a failed check after claim. | Processing start and completion |
| UNKNOWN | Evidence is insufficient, for example after an ambiguous timeout. The target remains reserved. | Processing start, no completion |

Keep acceptance when known. Leave it null if a response was lost or a
definitive rejection preceded acceptance. A later verified outcome does
not justify inventing an acknowledgement time. An HTTP 200 can acknowledge
a request without proving completion. A running EC2 instance or available
RDS database may have been in that state before a reboot. Require evidence
specific to the target and request, such as a verified change of boot
identity or a correlated completion event. Without sufficient evidence
keep the outcome unresolved. Never infer failure just from elapsed time.

## Service contract

Construct [the repository](../../apps/backend/src/modules/audit/audit.repository.ts)
with the lazy **root** Prisma client getter. It uses parameterized Prisma SQL
with explicit columns, database defaults and autocommit. Do not inject a
transaction client or wrap dispatch in a database transaction.
[The service](../../apps/backend/src/modules/audit/audit.service.ts) checks
intent, resolves current permissions and returns frozen summaries containing
only requestId, action and status. Neither layer contacts AWS.

The backend handler must choose the action in server code, verify
Cognito authentication, require the ACTIVE middleware profile and the
corresponding permission, check assignment and obtain explicit confirmation.
EC2 actions require ec2:start, ec2:stop or ec2:reboot respectively. RDS
uses rds:start, rds:stop or rds:reboot. No read permission or ADMIN role
can substitute for the exact action grant. VIEWER alone cannot act.

Supply the original internal EC2 or RDS object from completed STS-verified
discovery under infrapilot-dev. Its object identity is tracked in a WeakSet
and its fields and tags are frozen. Public data, deserialized objects and
fabricated tags cannot supply this proof. The service checks account, region,
type, stable ID, eligibility and exact Development tags. It deliberately
omits optional resource names to avoid retaining arbitrary label contents.
Only the client UUIDv4 key can come directly from the request.

At creation and claim, a parameterized query joins the current ACTIVE user,
their exact resource assignment and the full role and permission set in one
statement. It derives the registered UUID and canonical roles from that
result. The service also checks the verified middleware permission. Discovery
provenance does not prove freshness. Obtain fresh authenticated context and
current resource eligibility and state immediately before dispatch. A
revocation can race with the subsequent write or provider call.

### Lifecycle caller example

These examples assume a verified profile, approved action, fresh internal
discovery results and a server-selected target. The actual EC2 handler also checks for replays before discovery.

```ts
const audit = createAuditService(config, createAuditRepository(database.getClient));
const result = await audit.createOperation({ actor, resource, action }, idempotencyKey);
if (!result.created) return result.operation;

// After renewed checks, use the original receipt in the same service instance.
const claim = await audit.claimOperation(result.operation, {
  actor: currentActor, resource: currentResource, action,
});
// Repeat targeted discovery and authorization after the claim.
await audit.revalidateClaim(claim, { actor: currentActor, resource: finalResource, action });
// Only this successful claimant may proceed after final live checks.
```

Pass the original returned object to the next method. The object identity
is a process-local receipt. A serialized DTO, replay or another service
instance has no authority to continue processing. Never accept these objects
from clients. Use the following calls only with independent outcome evidence.

```ts
const accepted = await audit.markAccepted(claim, providerRequestId);
// Only after separate operation-specific completion verification
const completed = await audit.markSucceeded(accepted, observedState);
```

### Idempotency and concurrency

The INSERT omits identifiers, status, timestamps and outcomes. PostgreSQL
assigns REQUESTED and the initial times. ON CONFLICT DO NOTHING covers both
unique indexes without aborting a transaction. If no row returns, a separate
statement with a fresh snapshot looks up only the current actor and key.
An identical stable target and action returns the existing summary with
created=false, even after completion. A changed intent yields
IDEMPOTENCY_CONFLICT. No matching key yields RESOURCE_BUSY without identifying
the holder. A racing release may conservatively report busy. No automatic
retry occurs. A terminal row frees its resource slot but preserves its key.

The partial unique index covers REQUESTED, IN_PROGRESS, ACCEPTED and UNKNOWN
across actors. Each transition is one conditional UPDATE matching request ID,
actor, registered target, action and expected status. Only a returned row
confirms the change. A miss triggers a scoped existence check to distinguish
OPERATION_NOT_FOUND from TRANSITION_CONFLICT. There is no unconditional retry.
Milestones and updated_at use the same database timestamp, bounded below by
the previous updated_at. The database defaults and compare-and-set updates
avoid client clocks.

| Method | Required current status | Result |
| --- | --- | --- |
| claimOperation | REQUESTED | IN_PROGRESS with processing start and safe previous state |
| markAccepted | IN_PROGRESS | ACCEPTED with acceptance time and optional UUID request ID |
| markSucceeded | ACCEPTED | SUCCEEDED with completion time and optional safe observation |
| markFailed | IN_PROGRESS or ACCEPTED | FAILED with completion time and predefined definitive error |
| markUnknown | IN_PROGRESS or ACCEPTED | UNKNOWN with an uncertainty code and no completion time |

Use markFailed only for a definitive failure. After ambiguous dispatch or
a lost response use markUnknown with the current receipt. Preserve any
recorded acceptance. No method leaves UNKNOWN, SUCCEEDED or FAILED.
A reboot requires evidence beyond running or available. The future caller
must establish completion before calling markSucceeded.

Failure to record or claim means **no dispatch**. A crash, revoked access
before claim or lost write acknowledgement may leave a reserved slot. A
failed post-dispatch update can leave the database behind AWS, even if a
write actually committed. Stop processing and require controlled investigation.
Never redispatch or guess the outcome. PostgreSQL and AWS cannot guarantee
exactly-once execution together. Only accepted EC2 and RDS Start and Stop
observations can resume automatically. Dispatch never resumes.

The actor, resource and status indexes each end with requested_at to support
filtered time ranges. A separate requested_at index supports global chronology.
The partial unique index and CHECK constraints live in SQL. Preserve them
when reviewing future Prisma migration diffs. A full unique constraint on
managed_resource_id would incorrectly prevent subsequent operations.

## Security boundary

The migration owner grants only the projected lookup/RETURNING columns,
the initial intent fields and the mutable processing columns. SELECT on
updated_at supports monotonic timestamps. No name, error details or provider
ID can be read by this repository. Existing runtime lookup grants stay
intact. No schema privileges, broad table privileges or default grants change.
Column permissions apply across rows. Direct SQL with runtime credentials
can bypass service transition rules within the granted columns. Protect both IDs, actor, role snapshot, idempotency key,
target identity, snapshots, action and request time from arbitrary changes.
Never grant general deletion or truncation. The table has no tamper protection
and cannot provide an immutable event history or represent all denied attempts.

AuditError exposes a fixed code. Map it explicitly at any future HTTP boundary.
Invalid context, permission, scope, assignment and key errors stop before insert.
Prisma failures become AUDIT_UNAVAILABLE without the original exception.
Only defined application failure codes select fixed messages. Unrecognized
state strings and non-UUID provider request IDs become null.
Length and character checks alone cannot detect secrets. Exclude AWS keys
and session credentials, Cognito access, ID and refresh tokens, passwords,
authorization headers, request bodies, SDK objects, SQL errors and stack
traces from every field. Treat resource labels as untrusted. No arbitrary
JSON or raw payload column exists.

## Owner deployment

Use the [local setup](../database/README.md) with the reviewed migration
login. From PowerShell, verify the database and all pending files first.

```powershell
Set-Location -LiteralPath 'D:\infrapilot'
pnpm db:status
pnpm db:migrate:status
Get-Content -LiteralPath 'apps/backend/prisma/migrations/20261226020000_grant_audit_operations/migration.sql'
pnpm db:validate
```

A pending migration can produce exit code 1. Starting from deployed 013A, expect only
20261226020000_grant_audit_operations pending. Stop for any unexpected
target, failed history or additional pending SQL. Deploy applies **all**
pending migrations. The 013B SQL contains only three column grants in a transaction.
After review and owner approval only:

```powershell
pnpm db:migrate:deploy
pnpm db:migrate:status
pnpm db:generate
pnpm db:check
docker compose exec postgres psql -X -h 127.0.0.1 -U infrapilot_migrator -d infrapilot -W -v ON_ERROR_STOP=1
```

### Post-deployment checks

At the psql prompt run these read-only queries. Verify the local target,
successful migration, zero rows at initial deployment, six actions and six
statuses. Compare validated constraints and index predicates to the SQL.
Expect two restrictive foreign keys, the parent identity index and exactly
one unresolved-operation index including UNKNOWN. Expect table_access and schema_create false. The effective column query
must match the migration exactly (7 SELECT, 10 INSERT, 10 UPDATE and zero
REFERENCES). Stop and investigate any discrepancy.

```sql
SELECT current_database(), current_user;
SELECT finished_at, rolled_back_at FROM public._prisma_migrations
WHERE migration_name = '20261226020000_grant_audit_operations';
SELECT count(*) FROM public.audit_operations;
SELECT enum_range(NULL::public.audit_action), enum_range(NULL::public.audit_operation_status);
SELECT conname, convalidated, pg_get_constraintdef(oid)
FROM pg_constraint WHERE conrelid = 'public.audit_operations'::regclass ORDER BY conname;
SELECT indexname, indexdef FROM pg_indexes
WHERE schemaname = 'public' AND (tablename = 'audit_operations'
    OR indexname = 'managed_resources_audit_identity_key') ORDER BY indexname;
SELECT has_table_privilege('infrapilot_app', 'public.audit_operations',
    'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS table_access,
    has_schema_privilege('infrapilot_app', 'public', 'CREATE') AS schema_create;

SELECT privilege, count(*) AS columns_allowed, array_agg(attname ORDER BY attnum) AS names
FROM pg_attribute
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) AS checks(privilege)
WHERE attrelid = 'public.audit_operations'::regclass AND attnum > 0 AND NOT attisdropped
  AND has_column_privilege('infrapilot_app', attrelid, attnum, privilege)
GROUP BY privilege ORDER BY privilege;
```

Exit with `\q`. The [offline tests](../../apps/backend/tests/audit.operations.test.ts)
inspect SQL and schema text, generated enums and JavaScript examples.
[Service tests](../../apps/backend/tests/audit.service.test.ts) simulate claims
and conflicts with mocked query responses and AWS clients. [Repository tests](../../apps/backend/tests/audit.repository.test.ts)
inspect parameterized statements and exact migration grants. These checks,
Prisma validation and the connection diagnostic cannot prove enforcement.
The existing integration command only checks the User model. On a separately
approved [disposable PostgreSQL 17 cluster](../database/README.md#optional-integration-check),
replay the migrations and use synthetic rows to check mismatched identities,
parent deletion restrictions, invalid timestamps, duplicate requests and
cross-actor conflicts. In separate transactions verify a second unresolved
insert cannot succeed after the first commits, including UNKNOWN, and a new
key can succeed after definitive completion. Never perform these write tests
on the owner's application or shadow database.

## RDS completion and recovery

The [shared lifecycle flow](../../apps/backend/src/modules/resources/lifecycle.operation.ts)
uses the same audit table, action enum, grants, identity constraints and
unresolved index for both providers. No migration is needed. RDS authorizes
the verified DbiResourceId before actor-scoped replay and state checks.
A matching key on the same registration and action returns its receipt.
Changing intent conflicts. Only a newly inserted REQUESTED receipt can claim
IN_PROGRESS. A failed insert or claim prevents dispatch. The final identity,
state and permission checks precede one mutation. Persist ACCEPTED on
verified acknowledgement, FAILED for definitive rejection or failed final
checks and UNKNOWN for ambiguous dispatch. If persistence fails after sending,
report uncertainty and the request ID. Never resend or infer failure.

The [RDS observer](../../apps/backend/src/modules/resources/rds.reconciliation.service.ts)
uses the same [loop](../../apps/backend/src/modules/resources/reconciliation.loop.ts)
and parameterized query pattern as EC2. Independent provider timers run
immediately after listen, then every 15 seconds with at most four rows each.
Each skips overlapping cycles and aborts outstanding reads at shutdown.
No transaction spans AWS. The database clock and updated_at acceptance
invariant below apply to both. Reconnects resume accepted work without
reclaiming or redispatching it.

For RDS_START and RDS_STOP the observer filters by immutable ID, validates
the current name and ARN, configuration, scope and tags and conditionally
records available or stopped respectively. SUCCEEDED frees the reservation
and records the observed state and completion timestamp. This observation
establishes neither SQL readiness nor exclusive causation. A temporary error
or mismatch cannot establish failure. The first eligible scan at or beyond
the configured window records UNKNOWN, retaining the reservation. The default
90 minutes accommodates recovery substantially longer than the EC2 window
while bounding polling. [RDS startup can take hours](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_StartInstance.html).
Set AWS_RDS_OBSERVATION_MINUTES only to a whole number from 15 through 360.
Changing it also changes the deadline of existing accepted RDS operations.

RDS_REBOOT stays ACCEPTED and reserved regardless of age. A transition from
rebooting to available could result from maintenance or another operator.
The mutable summary stores no durable sequence of independently timed
observations tied to a provider operation. Recording intermediate progress
would also break the current clock invariant. A poll can miss the outage.
Do not infer completion. Keep live reboot tests blocked. For owner review,
preserve the immutable identity, request IDs and times, correlate provider
events and independently trusted pre/post PostgreSQL engine start times,
exclude other restarts and document the evidence. Require separately reviewed
resolution authority. The investigation rules below also apply to RDS.
No stale REQUESTED or IN_PROGRESS dispatch, automatic UNKNOWN recovery or
force-unlock path exists.

## EC2 completion and recovery

The [EC2 service](../../apps/backend/src/modules/resources/ec2.lifecycle.service.ts)
authorizes the actor and checks for matching keys before AWS discovery.
A new intent requires fresh eligibility before durable REQUESTED creation.
Only the original returned receipt can be claimed. The service repeats STS,
target inspection and database authorization after claiming, directly before
the single mutation. A post-claim validation failure records FAILED using
AUTHORIZATION_REVOKED, STATE_CONFLICT or PREFLIGHT_FAILED. A lost claim
acknowledgement or failed pre-dispatch audit write blocks dispatch and can
leave a slot reserved. Correlate by request ID whenever available.

Record ACCEPTED on provider acknowledgement and FAILED with AWS_REJECTED
only for definitive rejection. Record UNKNOWN after ambiguous dispatch.
If the final write fails, return the uncertain response without asserting
which state committed. Never attempt a second write that guesses the AWS
outcome. The API does not mark operations SUCCEEDED. REQUESTED, IN_PROGRESS,
ACCEPTED and UNKNOWN reserve the resource across all actors.

### Bounded observation

The [observer](../../apps/backend/src/modules/resources/ec2.reconciliation.service.ts)
is off by default. With [explicit configuration](../aws/README.md#ec2-reconciliation-reads)
it starts after HTTP listen and checks immediately, then every 15 seconds.
Busy ticks are skipped. SIGINT and SIGTERM stop scheduling, cancel reads
and drain the cycle before database disconnect. Errors produce fixed warnings
without provider, database or user details. No transaction spans an AWS call.

The [parameterized query](../../apps/backend/src/modules/audit/audit.reconciliation.repository.ts)
selects at most four ACCEPTED EC2_START or EC2_STOP rows for the configured
account and region, ordered by request UUID. A cursor advances past full
pages and wraps after a short page. The cursor is disposable. On restart,
PostgreSQL supplies all eligible work again. There is no in-memory claim
reconstruction, user impersonation, actor change or dispatch.

The composite foreign key binds the registration to the recorded identity.
The existing SELECT grants cover that join, the transition reference and
updated_at. The accept transition sets updated_at and accepted_at to the
same instant and no code updates a row while keeping it ACCEPTED. Preserve
this invariant or switch to a reviewed accepted_at grant before adding
progress writes. No additional migration or privilege is needed.

- A fresh verified running observation after Start or stopped observation
  after Stop permits the existing conditional ACCEPTED to SUCCEEDED update.
  PostgreSQL records observed_state and completed_at. Leaving the partial
  unique index frees the slot. A competing update must match the same
  request, actor, registration, action and prior status. A loser cannot
  overwrite a terminal result. Multiple processes can duplicate reads.
- Transitional state, failed verification or a temporary dependency error
  provides no success or failure evidence. Try another bounded read on a
  later cycle. PostgreSQL measures age from acceptance, including downtime.
  The process uses monotonic elapsed time to discard late reads. On the
  first scan at or beyond ten minutes, move ACCEPTED to UNKNOWN without
  AWS access. A backlog or outage can delay that write. UNKNOWN retains
  the slot permanently under the current rules.
- These limits are local scheduling choices. A single verified desired
  state establishes neither application readiness nor exclusive causation.
  Reboot remains excluded from observation and expiry in the current build.

**014I.2C Reboot review.** The frontend and backend both have static
approval locks. No environment switch enables Reboot. With approval simulated
in offline tests, a confirmed EC2 reboot uses the current actor, assignment,
action grant, two running-state preflights, audit claim and one SDK send.
[RebootInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_RebootInstances.html)
only queues work. An acknowledged request stays ACCEPTED. An ambiguous send
stays restricted. The proposed worker uses database age, including across
restart. At the first healthy pass at or after ten minutes it conditionally
moves an unverified ACCEPTED reboot to UNKNOWN, retaining the unique reservation.
It never infers success from instance state. No automatic success or release
path exists. The evidence and separately approved resolution in steps 4 and 5
below are prerequisites for live use. Keep IAM Reboot access excluded.

### Owner investigation and crash recovery

1. Stop submissions and keep execution disabled. Retain the original key
   privately. Use separately authorized read access to correlate request ID,
   actor, registration, account, region, instance ID, action, timestamps,
   provider request ID and available provider events. Check for concurrent
   operators and external automation. Preserve evidence in a restricted
   incident record. Never publish raw audit or provider output.
2. After restart, only accepted Start and Stop observations can resume.
   REQUESTED precedes claim, but a missing acknowledgement is inconclusive.
   IN_PROGRESS may already have reached AWS. Preserve both records. Never
   claim an old request, repeat a command, change keys or unlock by age.
3. For UNKNOWN, investigate dispatch and subsequent independent evidence.
   An unresolved read or missing event proves neither success nor failure.
   Keep the reservation if evidence is incomplete. No UNKNOWN transition
   or automatic recovery is available.
4. For ACCEPTED reboot, compare a trusted pre-request OS boot identifier
   with a changed identifier and boot time after dispatch on the same
   verified instance. Correlate the request and rule out unrelated restarts.
   Running, elapsed time, healthy checks and CloudTrail acceptance alone
   are insufficient. No reliable boot evidence collector is integrated.
   Live reboot tests remain blocked.
5. Record the reviewer, evidence and proposed resolution. Require separate
   owner approval for a narrowly scoped recovery change with an atomic
   identity and prior-status check. The current system provides no general
   resolution tool. Do not edit rows directly or bypass constraints.

### Disposable PostgreSQL verification

The [integration test](../../apps/backend/tests/ec2.reconciliation.integration.ts)
covers both providers, is separate from the offline suite and writes synthetic records. Use only a
fresh, disposable loopback PostgreSQL 17 cluster with the seven existing SQL
fixtures and NOLOGIN infrapilot_app role from the
[isolated setup](../database/README.md#optional-integration-check).
Use a non-owner infrapilot_test login inheriting infrapilot_app, no extra
audit privileges, an empty audit table and the following synthetic seed
in that cluster only. Never use the development, shadow or AWS database.

```sql
GRANT infrapilot_app TO infrapilot_test;
INSERT INTO public.users (id, cognito_sub, status)
VALUES ('11111111-1111-4111-8111-111111111111', 'isolated-test', 'ACTIVE');
INSERT INTO public.managed_resources (id, aws_account_id, region, resource_type, aws_resource_id)
VALUES ('22222222-2222-4222-8222-222222222222', '111111111111', 'us-west-2', 'EC2', 'i-01234567'),
       ('33333333-3333-4333-8333-333333333333', '111111111111', 'us-west-2', 'RDS', 'db-' || repeat('A', 26));
```

With TEST_DATABASE_URL set privately as in the isolated setup, run from
the repository root. Destroy the disposable cluster after the test.

```powershell
$env:DISPOSABLE_AUDIT_TEST = 'true'
try {
    pnpm --filter @infrapilot/backend exec node --import tsx --test tests/ec2.reconciliation.integration.ts
} finally {
    Remove-Item Env:DISPOSABLE_AUDIT_TEST, Env:TEST_DATABASE_URL -ErrorAction SilentlyContinue
}
```
