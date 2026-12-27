# 014I operational review and 014J owner runbook

**NOT READY for live operations.** The RDS lookup blocker cleared in 014I.2B.
EC2 stop protection and effective access remain unverified. Stop before additional AWS checks, browser login, IAM
changes or activation. Each approval below is independent.
Keep account, names, IDs, ARNs, session data and raw output out of source control.

## Local evidence, 27 December 2026

- [x] Docker Desktop Linux 29.5.2, approximately 26 GiB free on C and 283 GiB
  on D at inspection. Adequate for the current checks. Recheck before builds.
  Existing application PostgreSQL healthy on loopback port 5433. Both the
  application and previous 014G volumes remain. Never prune or reinitialize.
- [x] Node 24.22.3 and cached pnpm 10.34.4. Backend development configuration,
  Cognito pool/client correspondence, frontend domain and local redirects checked.
  Inventory integration is **on**. Execution and both reconciliation flags are
  explicitly false. Even opening Overview can initiate AWS reads.
- [x] `db:check` and schema validation passed. A read-only transaction found
  seven completed, non-rolled-back migrations with matching file checksums.
  One ACTIVE ADMIN, one EC2 and one RDS assignment in the configured account
  and us-west-2. Both IDs match the expected formats, including DbiResourceId.
  ADMIN, OPERATOR and VIEWER have 13, 9 and 3 grants respectively. Reboot
  grants exist for the first two but both routes and services reject execution.
- [x] Runtime role lacks broad public table rights, public schema creation,
  migrator membership and elevated role flags. Effective column rights match
  lookup and audit grants. Zero unresolved operations. Valid unique index on
  managed resource covers REQUESTED, IN_PROGRESS, ACCEPTED and UNKNOWN.
  This is point-in-time evidence. Recheck before each stage.
- [x] 014I.2A typechecks, builds and offline tests passed (318 backend, 195 frontend).
  Eleven historical PostgreSQL passes were not rerun.
- [ ] Owner must confirm the browser identity, exact provisioned IAM role,
  effective policies, remaining eligibility checks and maintenance window.
  No live browser walkthrough was performed.

## Gate A — approve read-only identity and inventory checks

### 014I.1 verification record

On 27 December 2026 at approximately 08:29 UTC, after owner SSO renewal,
STS matched the configured account and an assumed AWSReservedSSO role with
the configured permission-set name and a valid generated suffix. No independent
full role ARN or role ID was available for comparison. All three pnpm AWS
diagnostics exited successfully. The local READ ONLY check reconfirmed one
ACTIVE ADMIN with both regional assignments and no unresolved receipts.
Lifecycle execution and both observers remained explicitly false.

| Assigned resource | Read-only evidence | Decision |
| --- | --- | --- |
| EC2 | Instance ID, owner, us-west-2 AZ and both exact tags matched. Running (16), t2.micro, attached EBS root. No Spot, managed operator or Auto Scaling group indicator. | Start ineligible while running. Stop blocked because DescribeInstanceAttribute for disableApiStop returned UnauthorizedOperation. Protection remains unknown. |
| RDS | Registered DbiResourceId resolved to one available standalone Single-AZ PostgreSQL instance. Reverse lookup by name matched the immutable ID and exact account, region and name ARN. Both tags matched. No replica, cluster, pending rename or pending Multi-AZ indicators. | Start ineligible while available. Stop and observation blocked by the target filter below. |

**RDS eligibility discrepancy.** Both live SDK descriptions passed inventory
mapping. All four subnets carried an empty SubnetOutpost object with no ARN.
[describeRdsTarget](../../apps/backend/src/integrations/aws/rds/rds.service.ts)
previously rejected any truthy SubnetOutpost, including an empty object. Both actual
read-only calls returned no target, by name and by DbiResourceId. This
affected capability checks, dispatch preflight and reconciliation.

**014I.2A offline correction.** The [placement check](README.md#rds-subnet-placement-014i2a)
now accepts the observed empty objects while retaining the regional AZ and
all other eligibility requirements. Mocked tests cover Start and Stop
capabilities, preflight before and after claim, and immutable-ID observation.
An empty object alone does not establish placement.

IAM GetRole, ListAttachedRolePolicies and ListRolePolicies returned AccessDenied.
Inventory reads worked, but neither effective lifecycle access nor the absence
of excess access was established. Follow the [IAM owner procedure](gate-a-iam.md#owner-console-procedure-if-role-inspection-is-denied).
No policy change, mutation probe or lifecycle execution occurred. Do not proceed to 014J.

### 014I.2B live read-only revalidation

On 27 December 2026 at 14:15 UTC, named-profile STS matched the expected
account and AWSReservedSSO role for InfraPilotReadOnly. Both corrected
backend lookups passed, by registered DbiResourceId and current name.
The ARN, account, us-west-2 region, identity and both development tags
agreed. The database was available, standalone, Single-AZ PostgreSQL,
with no cluster or replica indicators. Both SDK responses had four empty
SubnetOutpost objects and no Outpost ARN. Independently of those objects,
all four subnet AZ names were standard Oregon zones and included the
instance's standard AZ. This evidence came from RDS descriptions only.

The read-only state check accepted Stop and rejected Start while available.
No live dispatch, worker run or IAM write permission was tested. The same
ACTIVE ADMIN held both local assignments. Two read-only snapshots showed
zero unresolved receipts, unchanged assignments and unchanged public table
write counters. These counters are supporting evidence, not a row-level audit.
The four local environment files compared byte-for-byte equal. All three
execution and reconciliation switches were false.

The previous EC2 attribute denial remains unresolved. No EC2 state or
protection recheck was made in this stage. Review the
[private inline policy proposals](gate-a-iam.md#014i2b-private-proposals)
and inspect all authorization layers before approving a read-only correction.
Do not enable execution or advance to 014J.

The local `infrapilot-dev` profile has an SSO session and role, and matches
the backend account and region. The [SDK factory](../../apps/backend/src/integrations/aws/aws.clients.ts)
supplies explicit fromSSO credentials without the default credential chain,
ignores configured endpoint URLs and pins one temporary credential set for
each lifecycle request. STS checks account and assumed-role ARN shape, not
the exact permission-set role name. Protect the profile and compare the
actual role independently. No AWS key material was found in reviewed frontend
source or configuration. Do not use credential overrides or custom endpoints.

**Owner only after approval.** Use a clean PowerShell session and AWS CLI v2.
Review the local profile first. If expired, obtain separate sign-in approval
before `aws sso login --profile infrapilot-dev`. Stop at any error. Run each
section separately and examine results privately. Use independently approved
values, never values learned solely from the responses.

~~~powershell
$cli = @('--profile','infrapilot-dev','--region','us-west-2','--no-cli-pager','--output','json')
$account = Read-Host 'Approved account ID'
$role = Read-Host 'Approved exact assumed-role name'
$ec2 = Read-Host 'Assigned EC2 instance ID'
$dbi = Read-Host 'Registered immutable DbiResourceId'
$name = Read-Host 'Approved current RDS identifier'
if ($account -notmatch '^\d{12}$' -or !$role -or $ec2 -cnotmatch '^i-([a-f0-9]{8}|[a-f0-9]{17})$' -or $dbi -cnotmatch '^db-[A-Z0-9]{26}$' -or $name -cnotmatch '^[a-z][a-z0-9-]{0,62}$') { throw 'Invalid inputs' }
$who = aws sts get-caller-identity @cli | ConvertFrom-Json
if ($LASTEXITCODE -or $who.Account -cne $account -or !$who.Arn -or !$who.Arn.StartsWith("arn:aws:sts::${account}:assumed-role/$role/",[StringComparison]::Ordinal)) { throw 'Identity mismatch' }
~~~

~~~powershell
aws ec2 describe-instances --instance-ids $ec2 --query "Reservations[].{Owner:OwnerId,Target:Instances[].{Id:InstanceId,State:State,AZ:Placement.AvailabilityZone,Root:RootDeviceType,Volumes:BlockDeviceMappings[].Ebs.VolumeId,Market:InstanceLifecycle,Spot:SpotInstanceRequestId,Operator:Operator,Tags:Tags[?Key=='ManagedBy'||Key=='Environment'||Key=='aws:autoscaling:groupName']}}" @cli
if ($LASTEXITCODE) { throw 'EC2 inspection failed' }
aws ec2 describe-instance-attribute --instance-id $ec2 --attribute disableApiStop --query '{Id:InstanceId,Protected:DisableApiStop.Value}' @cli
if ($LASTEXITCODE) { throw 'Stop protection unavailable' }
~~~

Require one matching owner and instance, standard Oregon AZ, EBS root and
reviewed attached storage, on-demand, unmanaged, outside Auto Scaling, no
Spot request and explicit false protection. Check for ephemeral data,
dependencies, IP changes and replacement automation. Never disable protections.

~~~powershell
aws rds describe-db-instances --filters "Name=dbi-resource-id,Values=$dbi" --query "DBInstances[].{Id:DbiResourceId,Name:DBInstanceIdentifier,Arn:DBInstanceArn,State:DBInstanceStatus,Engine:Engine,AZ:AvailabilityZone,MultiAZ:MultiAZ,Secondary:SecondaryAvailabilityZone,Cluster:DBClusterIdentifier,Source:ReadReplicaSourceDBInstanceIdentifier,ClusterSource:ReadReplicaSourceDBClusterIdentifier,Replicas:ReadReplicaDBInstanceIdentifiers,ReplicaClusters:ReadReplicaDBClusterIdentifiers,Mode:ReplicaMode,StatusInfo:StatusInfos,PendingRename:PendingModifiedValues.DBInstanceIdentifier,PendingAZ:PendingModifiedValues.MultiAZ,Custom:CustomIamInstanceProfile,Automation:AutomationMode,System:DBSystemId,CustomerIP:CustomerOwnedIpEnabled,MultiTenant:MultiTenant,Outposts:DBSubnetGroup.Subnets[].SubnetOutpost,Tags:TagList[?Key=='ManagedBy'||Key=='Environment']}" @cli
if ($LASTEXITCODE) { throw 'RDS inspection failed' }
aws rds describe-db-instances --db-instance-identifier $name --query 'DBInstances[].[DbiResourceId,DBInstanceIdentifier,DBInstanceArn,DBInstanceStatus]' @cli
if ($LASTEXITCODE) { throw 'Name check failed' }
~~~

Match exactly one result in each direction. Require the same immutable ID,
name, ARN, standard AZ, PostgreSQL, explicit Single-AZ, no cluster, replicas,
pending rename or topology changes, custom deployment, Outposts or unsupported
features. Both services need unique exact `ManagedBy=InfraPilot` and
`Environment=Development` tags. Reject missing tags or conflicting variants.
Inspect the two tag keys privately without filtering if ambiguity remains.
Freeze renames, replacements, tag edits and competing automation throughout.
RDS dispatch uses the current name even though audit and observation use
[immutable identity](https://docs.aws.amazon.com/cli/latest/reference/rds/describe-db-instances.html).
A final provider-side rename race remains.

## 014I.2C — EC2 owner launch checklist

Preparation only. The exact single statement is in the ignored local file
`.temp/task014i2c/attribute-read-statement.json`. The [IAM review](gate-a-iam.md)
explains how to inspect effective access. Check every affected assignment,
boundary and inherited SCP first. Preserve all restrictions. The attribute
read covers other attributes too. Never disable stop protection.

1. After approval, have the IAM owner resolve the denied attribute read.
   With separately authorized reads, repeat Gate A identity and EC2 checks
   using the intended backend role. Require the exact account, role, instance,
   tags, region, attached EBS root, running state and explicit false protection.
2. Before Stop, agree on downtime, charges, backups and a restoration
   operator with independently verified Start authority. Review each
   stage policy privately. Keep the read-only permission set read-only.
   The backend only accepts the named infrapilot-dev profile. A separate
   execution role needs an approved binding to that name and a fresh SSO
   session. Recheck STS after any change. A dashboard capability does not
   prove IAM mutation permission.
3. Use the disabled walkthrough in Gate C first. Confirm no unresolved
   operations. Stop the walkthrough backend before launching the approved
   stage. Use a fresh PowerShell window, no watch mode and one backend.
   Do not run the following until the owner has approved that EC2 stage.

~~~powershell
Set-Location D:\infrapilot
docker compose ps --all postgres
# Only if the existing application container is stopped
# docker compose start postgres
pnpm db:check
if ($LASTEXITCODE) { throw 'Database check failed' }
pnpm build:backend
if ($LASTEXITCODE) { throw 'Backend build failed' }
aws sso login --profile infrapilot-dev
if ($LASTEXITCODE) { throw 'Sign-in failed' }
pnpm aws:check
if ($LASTEXITCODE) { throw 'Identity check failed' }
# Confirm the exact approved assumed role separately using Gate A before continuing.
~~~

Only after the identity comparison and approval, in that same temporary shell:

~~~powershell
$env:NODE_ENV = 'development'
$env:AWS_PROFILE = 'infrapilot-dev'
$env:AWS_REGION = 'us-west-2'
$env:AWS_INTEGRATION_ENABLED = 'true'
$env:AWS_RDS_RECONCILIATION_ENABLED = 'false'
$env:AWS_EC2_RECONCILIATION_ENABLED = 'true'
$env:AWS_LIFECYCLE_ENABLED = 'true'
pnpm start:backend
~~~

Keep the existing approved AWS_EXPECTED_ACCOUNT_ID. In another window run
`Set-Location D:\infrapilot` and `pnpm dev:frontend`. Open
http://localhost:5173/login. Check EC2 Instances, one exact target, fresh
inventory and completed recovery. Confirm once through the UI only.
Follow the stage matrix and stop rules below. Keep RDS and Reboot disabled.
After each verified stage close the temporary backend shell after graceful
shutdown. Obtain separate approval for Start. If the result is ambiguous,
do not retry or interrupt an active observer without the incident procedure.

## Gate B — IAM owner review, no policy applied

The [discovery example](discovery-policy.json) permits only the two regional
Describe inventory actions on `*`. It lacks stop-protection inspection and
all writes. It does not establish deployed access. Have the account owner
review the Identity Center assignment, provisioned role, inline and attached
policies, boundaries, session restrictions and SCPs. Reject broad managed
policies or additional grants. Remove any Reboot access. Exclude termination,
deletion, protection edits, tagging, snapshot creation and unrelated mutations.

Proposed allow-list delta for separate review, one stage at a time:

| Permission | Scope |
| --- | --- |
| ec2:DescribeInstances, rds:DescribeDBInstances | Regional inventory only, as in discovery example |
| ec2:DescribeInstanceAttribute | Approved tagged EC2 instance for stop protection. Review access to other attributes before granting. |
| ec2:StopInstances **or** ec2:StartInstances | `arn:aws:ec2:us-west-2:<account>:instance/<instance-id>` |
| rds:StopDBInstance **or** rds:StartDBInstance | `arn:aws:rds:us-west-2:<account>:db:<current-name>` |

Evaluate the exact EC2 ARN for the attribute read too. Substitute and compare
literal ARNs privately. Require StringEquals on `aws:RequestedRegion=us-west-2`
for all statements. For writes also require `aws:ResourceTag/ManagedBy=InfraPilot`
and `aws:ResourceTag/Environment=Development` together. Check support in the
[EC2](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonec2.html)
and [RDS](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonrds.html)
authorization tables. Never widen scope to make an error disappear.

After separate permission-check approval, have an IAM reviewer use the
[policy simulator](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_testing-policies.html)
with the exact role, action, ARN, region and both tag context keys. Require
allow only for the stage and simulated denial for other targets, regions,
absent/wrong tags, opposite actions, Reboot and destructive actions. Check
organization restrictions independently. Simulation is not proof of runtime access.
RDS has no equivalent Start/Stop dry run. Never send a real negative test.

For the approved EC2 action only, after Gate A, choose **one** CLI check.
Keep `--dry-run`. [DryRunOperation](https://docs.aws.amazon.com/cli/latest/reference/ec2/stop-instances.html)
is the expected permission result with nonzero exit. Any other result stops review.

~~~powershell
aws ec2 stop-instances --dry-run --instance-ids $ec2 @cli
aws ec2 start-instances --dry-run --instance-ids $ec2 @cli
~~~

## Gate C — owner browser walkthrough with execution off

Only after approval for Cognito and inventory reads, confirm all three flags
below are false. Run `pnpm db:check`, then `pnpm dev:backend` and
`pnpm dev:frontend` in separate terminals. Visit http://localhost:5173/login.
Use the approved Cognito identity. Check application access, Overview totals
and one assigned card per service. Verify that Start, Stop and Reboot are
disabled. Check paths and methods only, never export headers or tokens.

- Expect users/me, authorized inventory and operations/unresolved GETs.
  Confirm successful, untruncated recovery and no pending rows. Reload,
  reauthenticate if needed, and verify recovery again.
- Try manual refresh and observe automatic refresh about 30 seconds after
  completion while visible. Verify no lifecycle POSTs. Sign out and verify
  that private cards and receipts disappear, including after Back navigation.
- Stop for missing assignments, stale evidence, recovery failure or unexpected
  controls. Never bypass a disabled button. Record the outcome privately.

## 014J — one separately approved stage per window

Before **each** stage, repeat gates A–C and obtain explicit owner approval for
the stage number, exact actor, account, ARN, immutable ID, action, observer,
window, downtime, cost, evidence collection and recovery contact. Agree on a
restoration plan before stopping anything. Approval for Stop never authorizes
Start. Confirm working backups, quiesced writes, monitoring, sufficient SSO
lifetime, a single backend and operator, no pending operations and no other
automation. Check all actors with a read-only reviewer in the application DB:

~~~sql
BEGIN READ ONLY;
SELECT action, status, count(*), min(updated_at) AS oldest
FROM public.audit_operations
WHERE status IN ('REQUESTED','IN_PROGRESS','ACCEPTED','UNKNOWN')
GROUP BY action, status;
ROLLBACK;
~~~

### Future activation, never during 014I

Use an isolated development launch session on loopback with approved
`AWS_INTEGRATION_ENABLED=true`, `AWS_PROFILE=infrapilot-dev`, verified
account and region. Stop the disabled backend after draining requests.
Set the following **process-only** values before launching the single backend
with `pnpm dev:backend`. Never edit environment files. Confirm the intended
observer is initialized and reads work. The shared switch plus the matching
observer enables a service, not an individual action. Enforce action scope
separately through IAM. Keep the opposite observer off.

| Stage | AWS_LIFECYCLE_ENABLED | AWS_EC2_RECONCILIATION_ENABLED | AWS_RDS_RECONCILIATION_ENABLED |
| --- | --- | --- | --- |
| Baseline and exit | false | false | false |
| 014J.1 or 014J.2 | true | true | false |
| 014J.3 or 014J.4 | true | false | true |

### Stage matrix

Each row also requires its inventory Describe permission, the approved role,
service read and exact application action grant, direct assignment and the
common evidence and stop conditions below. EC2 Stop requires the attribute read.

| Stage | Provider state before → transition → required result | IAM write | Dialog and warning | POST suffix and receipt action | Cost exposure |
| --- | --- | --- | --- | --- | --- |
| 014J.1 EC2 Stop | running (16) → stopping → stopped (80) | ec2:StopInstances | Stop EC2 instance? Service interruption, unsaved work and instance-store loss | ec2/{instanceId}/stop · EC2_STOP | EBS and retained IP charges may continue |
| 014J.2 EC2 Start | stopped (80) → pending → running (16) | ec2:StartInstances | Start EC2 instance? Compute charges resume | ec2/{instanceId}/start · EC2_START | Compute, storage and network costs |
| 014J.3 RDS Stop | available → stopping → stopped | rds:StopDBInstance | Stop RDS database? Connections close, storage and backups continue, automatic restart | rds/{currentName}/stop · RDS_STOP | Storage, backups and applicable IP charges continue |
| 014J.4 RDS Start | stopped → starting → available | rds:StartDBInstance | Start RDS database? Charges resume and recovery may take hours | rds/{currentName}/start · RDS_START | DB compute, storage and applicable network costs |

Review [EC2 stop/start effects](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/how-ec2-instance-stop-start-works.html)
and [RDS temporary stops](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_StopInstance.html).
RDS starts automatically after seven consecutive stopped days. Schedule the
restoration decision earlier. Verify actual pricing separately before approval.

### Evidence and stop rules for every row

1. Compare fresh inventory, current AWS state and immutable registration.
   Require the exact advertised action, idle target and other service disabled.
   Check dialog name, identifier, type, region, Development, state and warning.
   Cancel on any mismatch. Confirm exactly once.
2. Expect one authenticated `POST /api/v1/resources/{suffix}` with
   `{"confirmed":true}` and one UUIDv4 Idempotency-Key. Expected new dispatch
   returns HTTP 202 with requestId, instanceId or dbInstanceIdentifier,
   the row's action and ACCEPTED. Record request ID and UTC times privately.
   A 200 replay is not evidence of a new send. Never replay to check progress.
3. Verify one PostgreSQL lifecycle REQUESTED → IN_PROGRESS → ACCEPTED →
   SUCCEEDED through authorized status reads and read-only audit inspection.
   Intermediate states may be brief. Confirm the observer sees the row's final
   state on the same identity, and a subsequent fresh inventory agrees. The UI
   must not infer AWS state from a receipt. Expect a locked target, acceptance
   refresh, status GETs and completion refresh. Verify no unresolved reservation.
   For Start also check workload health independently with the owner.
4. Only declare success with consistent evidence. Stop after that one action,
   drain requests, gracefully stop the process, discard temporary overrides,
   relaunch with all three switches false and check disabled controls.
   Remove temporary IAM access through the authorized IAM owner. Record evidence
   and wait for the next approval. Never automatically reverse a change.
5. On rejection, failed checks, 4xx/5xx, lost response, stale status, deadline,
   competing change or evidence mismatch, freeze new submissions immediately.
   Preserve evidence and follow the incident table. Do not blindly stop a
   healthy observer during a pending operation. If necessary, obtain owner
   approval for an observer-only restart with execution false and only the
   relevant observer true. It may update persisted receipts.

## Observation and incident procedure

The [worker](../../apps/backend/src/modules/resources/reconciliation.loop.ts)
runs immediately and every 15 seconds with one active cycle per service per
process, up to four rows per page. Reads normally have a 30-second ceiling
bounded by remaining observation time. PostgreSQL age governs expiry at 10
minutes for EC2 or the configured 90 minutes for RDS (15–360 supported).
Only ACCEPTED Start/Stop is resumed after restart. Updates compare request,
actor, resource, action and expected status. SDK mutations allow one attempt
with a 12-second dispatch abort. Neither shutdown nor an abort reverses AWS.
SIGINT/SIGTERM abort observers, close the HTTP listener, drain and disconnect.
There is no distributed worker lock, continuous readiness heartbeat or
guaranteed shutdown deadline. Liveness does not prove audit or observer health.
Have an operator watch logs, receipt age and independent state throughout.

The [frontend](../../apps/frontend/README.md#lifecycle-controls) validates
capabilities, rechecks confirmation, locks duplicate clicks and never retries
a POST. Per-session reads match service and actor-bound immutable reference.
Polling waits about five seconds and backs off 10/20/40 seconds. Four errors,
120 attempts or ten minutes pause tracking. Hidden/offline reads pause.
UNKNOWN stops polling. RDS may outlast the UI. Check authorized GET status
by request ID, not another mutation. Logout, token or identity changes and
detected revocation discard private feedback. An incomplete list locks actions.
A missing receipt after reload cannot reconstruct an unrecorded response.
The backend reserves before sending and rechecks the claim. This supports
supervised testing only with independent audit and provider evidence.

| Incident | Investigation while further changes are frozen |
| --- | --- |
| Stale REQUESTED | Check create/claim timestamps, process health, DB connectivity and competing requests. No automatic claim or release. |
| Stale IN_PROGRESS | Dispatch may already have happened. Correlate request, immutable target, UTC window, approved CloudTrail evidence and fresh state. Do not resend. |
| ACCEPTED past window | Check observer flags, worker warnings, SSO, scope, tags, database clock and writes. A healthy pass marks expired rows UNKNOWN. Never infer failure from age. |
| UNKNOWN or missing response | Keep the reservation. Compare owner-authorized audit, CloudTrail and provider evidence. Missing events or a matching state alone cannot prove causation. Escalate for separately reviewed recovery. |
| Expired SSO | Pause submissions. Obtain approval for named-profile sign-in and repeat STS/role checks. Check observation deadlines before resuming reads. |
| PostgreSQL outage | Stop new work. Check existing container, disk and db:check. Restore connectivity without reinitialization. Reinspect all unresolved rows and reconcile evidence from the outage. |
| Interrupted backend | Identify any in-flight request and last persisted status. After approved restart verify ACCEPTED observation only. Investigate other statuses individually. |
| FAILED or denial | Verify whether rejection or preflight failure was recorded. Review IAM, application grants and provider state before any new approval. |

Never edit audit rows, release a reservation manually, advance to another
stage or treat a timeout as a failed mutation. See [audit recovery](../audit/README.md#owner-investigation-and-crash-recovery).
