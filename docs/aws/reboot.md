# Task 016A | Reboot safety and verification

Task 016B integrates the dashboard. Keep these settings at their defaults.

```dotenv
AWS_EC2_REBOOT_ENABLED=false
AWS_RDS_REBOOT_ENABLED=false
```

Missing flags default to false. Malformed values fail startup. Each action
requires development AWS integration, the lifecycle switch and a ready
matching reconciliation worker. Turning off new Reboot dispatch still lets
that worker recover accepted operations. The dashboard accepts explicit
RDS reboot capabilities and blocks EC2 reboot even if advertised. No frontend
flag enables either operation. See the [dashboard checks](../../apps/frontend/README.md#lifecycle-controls).

## Common controls

Use infrapilot-dev, the pinned account and us-west-2. Verify the STS caller,
effective role policies, boundaries and organization restrictions. Require
ManagedBy=InfraPilot and Environment=Development. Review ec2:DescribeInstances
and rds:DescribeDBInstances discovery access. EC2 Stop still needs
ec2:DescribeInstanceAttribute. Scope ec2:RebootInstances to the assigned
instance ARN and rds:RebootDBInstance to the assigned DB ARN with region
and resource tag conditions. Review name reuse, renames and competing
automation before testing. RDS has no mutation dry run.

Both [POST routes](../api/README.md#ec2-lifecycle) require Cognito, an
active assigned ADMIN or OPERATOR with the specific action permission,
explicit confirmation and one idempotency key per intent. Repeat target and
authorization checks before dispatch. Send one command with a 12-second
timeout. Definitive rejection yields FAILED. Ambiguity yields UNKNOWN.
If persistence fails, investigate any stranded REQUESTED or IN_PROGRESS
row. Never replay the mutation. UNKNOWN retains the resource reservation.
No automated unlock or administrative override is provided.

## EC2

[RebootInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_RebootInstances.html)
queues work. A supported running EBS instance can remain
[running](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-lifecycle.html)
throughout. The worker expires ACCEPTED to UNKNOWN on its first healthy pass
after ten minutes. No EC2 reboot can be marked successful by this backend.
**Task 016C.1 locks EC2 Reboot independently of the environment.** The
configuration parser still validates the flag. Capabilities, the lifecycle
service and the SDK dispatch path require trusted verification readiness,
which currently always returns false. Authenticated and authorized valid
requests receive HTTP 503 before any reservation. Existing accepted receipts
can still expire. Keep the flag off pending trusted boot evidence and recovery review.

### Optional Systems Manager design for separate review

Demo support is unverified. First confirm OS, SSM Agent installation and
online managed-node status, instance role (AmazonSSMManagedInstanceCore
or equivalent) and [network connectivity](https://docs.aws.amazon.com/systems-manager/latest/userguide/setup-create-vpc.html).
Provide DNS and outbound HTTPS 443 to regional ssm and ssmmessages services,
plus ec2messages where required by legacy agents, via approved egress or
interface endpoints. No inbound administrative port is needed.

For [Run Command](https://docs.aws.amazon.com/systems-manager/latest/userguide/run-command-setting-up.html),
isolate the verifier. Restrict ssm:SendCommand to the exact instance and a
reviewed, change-controlled document with fixed behavior and no arbitrary
shell input. Pin and verify the document version. Limit ssm:GetCommandInvocation
access and use ssm:DescribeInstanceInformation only if needed for inspection.
Command execution can confer root privileges. Protect command output, log
access and document editing. Review endpoint hours, NAT and data processing,
logging, storage, optional KMS and applicable Systems Manager charges.

For trusted Linux guests, obtain a fresh /proc/sys/kernel/random/boot_id
before dispatch and durably bind it to the receipt, instance, account,
region and observation time. After acceptance, bound the wait for agent
recovery and require a fresh successful invocation on that same guest with
a changed boot ID. Correlate invocation IDs and times with provider evidence.
Exclude competing restarts. Agent outages, stale results, compromised guests
or uncertain attribution require investigation. No agent, document, policy
or evidence store was provisioned in this task.

## RDS

For an available standalone Single-AZ PostgreSQL instance, send
[RebootDBInstance](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_RebootDBInstance.html)
without forced failover. Plan for [service interruption and pending parameter changes](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_RebootInstance.html).
Require the exact name, ARN and immutable DbiResourceId, supported configuration
and rebooting in the successful command response. Persist observed_state =
rebooting atomically with ACCEPTED. Missing or conflicting response evidence
means UNKNOWN immediately. A later unrelated reboot cannot fill the gap.

Reconciliation reads by immutable ID. Only a fresh eligible available result
with persisted previous_state = available, rebooting evidence and acceptance
time can commit SUCCEEDED. The final observation replaces the marker in the
summary. This verifies the control-plane transition only. Failed reads or
missing markers cannot establish completion. The observation deadline
defaults to 90 minutes, then UNKNOWN retains the lock. The existing audit
columns and grants suffice. No new migration is required.

After frontend and recovery approval, verify IAM, readiness, assignments,
idle audit state and a maintenance window. Test RDS separately with owner
confirmation. Compare the receipt, persisted transition and fresh AWS state.
Keep reconciliation running and investigate uncertainty without resubmission.

### Controlled RDS activation after separate owner approval

First recheck the named SSO session, exact role, account, us-west-2, effective
RDS permissions, database identity and pending changes. Confirm an outage
window and suspend new submissions across all dashboard sessions. Wait for
any in-flight requests to drain. Run this read-only check immediately before
shutdown. A query error or any row blocks the restart.

```powershell
Set-Location D:\infrapilot\apps\backend
@'
import { createDatabase } from "./dist/database/database.client.js";
import { readDatabaseConfig } from "./dist/database/database.config.js";
const db = createDatabase(readDatabaseConfig(process.env));
try {
  const rows = await db.getClient().$queryRaw`
    SELECT status, count(*) AS n FROM public.audit_operations
    WHERE status IN ('REQUESTED','IN_PROGRESS','ACCEPTED','UNKNOWN') GROUP BY status`;
  if (rows.length) { console.log(rows); process.exitCode = 1; }
  else console.log("No unresolved operations");
} catch { process.exitCode = 1; } finally { await db.disconnect(); }
'@ | node --env-file=.env --input-type=module -
if ($LASTEXITCODE -ne 0) { throw 'Keep the backend running and investigate.' }
```

In the original backend console press Ctrl+C once. Wait for the shutdown
message and process exit. If no console is available, arrange a supervised
graceful shutdown before proceeding. Never substitute a forced process kill.
Repeat the reservation check. In a fresh dedicated PowerShell with no profile,
account, database or Cognito overrides, use the existing backend .env and
the reviewed compiled build. Close this shell after shutdown to discard flags.

```powershell
Set-Location D:\infrapilot\apps\backend
if (Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue) {
  throw 'Port 4000 is still occupied.'
}
$env:AWS_INTEGRATION_ENABLED = 'true'
$env:AWS_LIFECYCLE_ENABLED = 'true'
$env:AWS_EC2_RECONCILIATION_ENABLED = 'true'
$env:AWS_RDS_RECONCILIATION_ENABLED = 'true'
$env:AWS_EC2_REBOOT_ENABLED = 'false'
$env:AWS_RDS_REBOOT_ENABLED = 'true'
node --env-file=.env dist/server.js
```

From another shell run `Invoke-RestMethod http://127.0.0.1:4000/api/v1/health`.
Expect status ok. Liveness alone cannot verify the worker or IAM. Sign in at
http://localhost:5173/rds and refresh. Check fresh authorized capabilities.
Stopped permits Start only. Available permits Stop and Reboot independently
according to grants. Transitional, busy or uncertain targets stay locked.
If stopped, obtain approval for Start first and verify the SUCCEEDED receipt
and actual available state before a separately approved owner Reboot.

### UNKNOWN recovery

Keep the backend running. Do not retry, switch to Stop/Start, delete history
or release the reservation. UNKNOWN is excluded from automatic reconciliation.
Capture the receipt ID and UTC window privately. Compare the immutable target,
audit timestamps and available provider request correlation against authorized
CloudTrail and RDS events. Check independent engine restart evidence if available
and rule out maintenance or competing actions. A current available state alone
cannot establish a reboot. Escalate for owner review and a separately approved,
evidence-based resolution. Without sufficient proof leave the resource locked.
