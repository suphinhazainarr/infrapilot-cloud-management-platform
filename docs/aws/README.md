# Local AWS diagnostics

See the [014I readiness review and 014J runbook](readiness.md) before any
live check. Obtain separate approval for reads and for each mutation.

The owner can run three read-only commands with the AWS SDK for JavaScript v3.
All require local development mode and an explicit opt-in. Each verifies
the caller with STS. The [resource APIs](../api/README.md) reuse these discovery services. The [inventory pages](../../apps/frontend/README.md)
and Overview call permitted APIs on entry, manual refresh and automatic refresh.
The public health endpoint checks Express alone.

| Root command | Scope after STS verification | Required inventory permission |
| --- | --- | --- |
| `pnpm aws:check` | Identity check only | None |
| `pnpm aws:ec2:list` | Eligible EC2 instances | `ec2:DescribeInstances` |
| `pnpm aws:rds:list` | Eligible standalone RDS DB instances | `rds:DescribeDBInstances` |

## Credentials and access boundaries

- An **IAM user** is an identity in one AWS account and can have long-lived
  access keys. InfraPilot has no need for those keys or root credentials.
- An **IAM role** provides a set of permissions that an authorized principal
  can assume. A role session supplies temporary credentials that expire.
  Follow [AWS IAM best practices](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html).
- **IAM Identity Center** lets a workforce identity sign in through the AWS
  access portal. A permission set and account assignment determine the role
  the developer can use. Use an existing, dedicated least-privilege assignment.
- A **named profile** selects local SDK configuration for a particular account,
  role and SSO session. The AWS CLI manages the login cache. The SDK can
  refresh a valid session. Keep that configuration and cache outside the repo.
- **AWS IAM** determines what the backend's role may do. **InfraPilot** must
  separately authenticate each application user and authorize each read and
  operation on each specific resource before returning any real data.
  [Frontend sign-in](../auth/README.md) grants no AWS permission. Backend
  token verification, service permissions and direct assignments apply independently.

## Owner setup on Windows

**Check the Identity Center instance type first.** Even for a single target
account, AWS account permission sets require an organization instance of
Identity Center. An [account instance](https://docs.aws.amazon.com/singlesignon/latest/userguide/account-instances-identity-center.html)
supports applications only. If you lack an approved organization instance
and account assignment, keep integration disabled. Review the identity setup
separately before making any changes to AWS Organizations or IAM.

1. Verify AWS CLI v2 with `aws --version`. If needed, follow the
   [Windows installation guide](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html).
2. Ask the account administrator for the approved account ID, Identity Center
   start or issuer URL, Identity Center region and dedicated permission set.
   Confirm the effective permissions, including any additional grants. Avoid
   administrator, power-user and service-wide access. If no suitable assignment
   exists, stop and have the administrator review the
   [permission set procedure](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtocreatepermissionset.html)
   and [account assignment procedure](https://docs.aws.amazon.com/singlesignon/latest/userguide/assignusers.html).
   Assigning a permission set can provision a role. This is a separate
   administrative decision. Nothing in this repository applies a policy.
3. If the named profile does not already exist, configure it yourself with
   `aws configure sso --profile infrapilot-dev`. This updates local AWS CLI
   configuration. Follow the [AWS CLI SSO wizard](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html).
   Select the approved account and permission set. Use the actual Identity
   Center home region for sign-in, which can differ from the application
   region. Set the default service region to `us-west-2`.
4. After reviewing the profile, sign in with
   `aws sso login --profile infrapilot-dev`. Complete the browser prompt.
   Do not share login links, device codes, credential files or tokens.
5. From the repository root, run `pnpm install` if needed. In a dedicated
   PowerShell window set the following process variables. Type the account
   ID locally when prompted. This keeps its value out of shell history.
   The example makes real SSO and STS requests when enabled. To read inventory,
   first confirm the role has the permission in the table above. Replace
   `pnpm aws:check` inside the `try` block with the chosen listing command.
   Each listing verifies identity before sending any EC2 or RDS request.

```powershell
$env:NODE_ENV = "development"
$env:AWS_REGION = "us-west-2"
$env:AWS_PROFILE = "infrapilot-dev"
$env:AWS_EXPECTED_ACCOUNT_ID = Read-Host "Expected 12-digit AWS account ID"
$env:AWS_INTEGRATION_ENABLED = "true"
try {
    pnpm aws:check
} finally {
    $env:AWS_INTEGRATION_ENABLED = "false"
}
```

Close the dedicated shell when done. No application `.env` file is necessary.
The backend also supports optional local overrides as shown in
[.env.example](../../apps/backend/.env.example). Process variables take
precedence. Keep integration disabled for routine development.

## Configuration and diagnostic behavior

| Variable | Behavior |
| --- | --- |
| `AWS_EC2_RECONCILIATION_ENABLED` | Separate EC2 observer, default `false`. Leave disabled. |
| `AWS_RDS_RECONCILIATION_ENABLED` | RDS Start and Stop observer. Defaults to false. |
| `AWS_RDS_OBSERVATION_MINUTES` | Whole minutes from 15 to 360. Default 90. |
| `AWS_LIFECYCLE_ENABLED` | Shared backend EC2 and RDS mutation switch. Defaults to false. Leave disabled. |
| `AWS_INTEGRATION_ENABLED` | Defaults to `false`. Only the exact values `true` and `false` are valid. |
| `AWS_REGION` | Defaults to `us-west-2`, the only allowed service region. |
| `AWS_PROFILE` | Required when enabled. Select an explicit named SSO profile such as `infrapilot-dev`. The default profile is rejected. |
| `AWS_EXPECTED_ACCOUNT_ID` | Required when enabled. Exactly 12 digits from a trusted source, including any leading zeros. |
| `NODE_ENV` | Defaults to `development`. Enabling AWS in test or production fails validation. |

When disabled, unrelated AWS region, account and profile settings are ignored.
The backend validates configuration without connecting to AWS during startup.
All commands check AWS settings independently of the HTTP listener.

HTTP discovery additionally requires the infrapilot-dev SSO profile.
After authentication, RBAC and an assignment check, the first eligible
request creates the shared client bundle. Each discovery verifies STS
again and retains the CLI deadlines, retry limits and pagination guards.
Shutdown drains HTTP requests before destroying clients. Liveness never
contacts AWS. Only the opt-in observer can initiate reads at startup after
the server starts listening. CLI output rules differ from the
[authorized HTTP fields](../api/README.md#successful-responses).

[Client initialization](../../apps/backend/src/integrations/aws/aws.clients.ts)
uses `fromSSO({ profile, ... })` from `@aws-sdk/credential-provider-sso` instead
of the default credential chain. Only the named IAM Identity Center profile
can supply credentials. A missing or invalid profile fails without falling back
to environment keys, another profile, or machine roles. See the
[SDK Identity Center provider guide](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sso-credentials.html).
For a future deployment, a reviewed execution-role credential source can
replace this local provider at client initialization. Production access
remains disabled.

The STS, EC2 and RDS clients are created on first use and reused within their
owner's lifetime. SDK requests use standard retries with at most two attempts,
a 3-second connection timeout and a 7-second request timeout. The STS send
also receives a 20-second abort signal. SSO sign-in and refresh can add time.
Each command destroys the clients it initialized on success or failure.

### Identity check

A successful `pnpm aws:check` initializes only STS and prints the following.

```text
AWS integration: enabled
AWS region: us-west-2
AWS authentication: successful
Expected account: verified
```

Exit code **0** means the expected account and assumed-role identity were
verified. **1** means a configuration or runtime error. **2** means the
check was disabled and made no request. pnpm may append its own lifecycle
error for either nonzero exit. A missing optional `.env` notice is harmless.

The command rejects root, missing identity fields, mismatched accounts and
unexpected [ARN formats](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_identifiers.html).
It never prints identifiers or raw SDK results. A matching account cannot
detect an overly privileged role in the same account. Review the exact
profile and its permission set before enabling the check.

### EC2 discovery

`pnpm aws:ec2:list` uses the same identity checks and exit codes. Success
also requires a complete inventory read. Compare the instance ID, type,
state and availability zone with the approved development instance. An
empty result is valid. Only instances with both exact tags
`ManagedBy=InfraPilot` and `Environment=Development` qualify. A recently
terminated instance may still appear in the
[EC2 response](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeInstances.html).
The mapper excludes it by its state name or the low byte of the
[state code](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_InstanceState.html).

The service allows 30 seconds for identity verification and all EC2 pages
combined. It aborts pending EC2 requests and withholds partial data on
failure. An SDK credential refresh may still take time to finish. See the
[discovery overview](../../README.md#list-development-ec2-instances) for
pagination limits and output fields. Keep inventory output private.

### RDS discovery

Run `pnpm aws:rds:list` in the enabled shell described above. The listing
uses [DescribeDBInstances](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DescribeDBInstances.html)
in `us-west-2`. It never opens database connections, runs SQL or changes AWS
resources. No demonstration DB is required. With no eligible instances,
the command exits with code 0 and prints the following.

```text
No eligible RDS DB instances found in us-west-2.
```

An empty result can also mean that every record was excluded. The API has
no tag filter and can return instances from other services. The backend
applies these checks to each [DBInstance](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DBInstance.html).

- Require a valid immutable `DbiResourceId` and exclude deleted records.
  Both discovery DTOs carry the STS-verified account internally. Conflicting
  EC2 reservation owners are excluded. See [resource access](../resources/README.md).
- The optional `TagList` must contain both exact pairs `ManagedBy=InfraPilot`
  and `Environment=Development`. Duplicate keys exclude the record. Missing
  tags never trigger a `ListTagsForResource` call.
- The [identifier and engine](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_CreateDBInstance.html)
  must identify a supported standard RDS instance. The identifier must be
  1–63 lowercase letters, digits or hyphens, start with a letter and have no
  trailing or consecutive hyphens. A supplied [DB instance ARN](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_Tagging.ARN.Constructing.html)
  must match the region, verified account and identifier.
- The [engine list](../../apps/backend/src/integrations/aws/rds/rds.mapper.ts)
  covers standard Db2, MariaDB, MySQL, Oracle, PostgreSQL and SQL Server
  editions. Missing or unknown engines, Aurora, RDS Custom, DocumentDB and
  Neptune are excluded.
- Cluster members, read replicas and sources with reported replicas are
  excluded. A standalone Multi-AZ DB instance with a standby can qualify.
  These checks use only the relationships reported by this regional call.

The service follows `Marker` through empty pages and requests up to 100
records per page. A repeated marker, a need for more than 100 pages, a
request error or the 30-second deadline including STS ends the command with
code 1 and no partial inventory. Disabled integration exits with code 2.

On success, check the DB identifier, engine, instance class, status and
availability zone. Treat the table as private. The CLI omits endpoints,
master usernames, secrets, tags, ARNs and account details. Both the ARN and
tags may contain sensitive data and remain in the backend DTO.

## Discovery permissions

[discovery-policy.json](discovery-policy.json) is a proposal only. Do not
apply it for the connectivity check. AWS documents that
[STS GetCallerIdentity](https://docs.aws.amazon.com/STS/latest/APIReference/API_GetCallerIdentity.html)
requires no explicit permission grant. Success does not establish permission
to read inventory, prove least privilege or verify a particular permission set.

Use the existing approved assignment. Review the role's effective permissions
separately. The example policy covers both `ec2:DescribeInstances` and
`rds:DescribeDBInstances`. Each listing uses only its own inventory action. The
[aws:RequestedRegion condition](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html#condition-keys-requestedregion)
limits the requested endpoint region for these grants to `us-west-2`.

Inventory requests can enumerate resources before individual identifiers are
known. Some list actions require `Resource: "*"`. The wildcard targets
regional inventory for these two actions and grants no other actions.
Review the [EC2](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonec2.html)
and [RDS](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonrds.html)
authorization tables for resource-level support when narrowing future queries.
Other attached policies can still grant additional permissions. Even metadata
such as resource names and tags can be sensitive.

## Troubleshooting

| Result | Next step |
| --- | --- |
| Disabled | Confirm the intended shell and enable only for a reviewed run. |
| Invalid configuration | Check the exact flag, development mode, service region, profile and account ID format. |
| Credentials unavailable or expired | Check the named SSO assignment and run `aws sso login --profile infrapilot-dev` again. |
| Account mismatch or unexpected identity | Stop. Verify the selected profile against the independently approved account and role. Never change the expected ID just to pass. |
| Access denied | Have an administrator review the Identity Center assignment, session and effective permissions. Do not add broad permissions. |
| No eligible instances | Verify the account, region and exact tag pairs. Check EC2 state or the RDS engine and replication relationships. An empty inventory is valid. |
| Repeated token, marker or page limit | No inventory was printed. Review the expected inventory size before retrying. Keep pagination tokens private. |
| Network error or timeout | Check DNS, HTTPS connectivity, firewall and proxy policy for the required AWS endpoints. Keep TLS validation enabled. |
| Unexpected error | Check CLI and SDK versions and the local profile setup. Share only sanitized diagnostic lines. |

Automated tests inject STS, EC2 and RDS responses and never need a login. No AWS
credentials, identity details or diagnostic output belong in frontend code,
Vite variables, HTTP responses or application storage.

## EC2 lifecycle prerequisites

See [backend readiness](../api/README.md#lifecycle-capabilities) and
[Reboot completion and prerequisites](reboot.md). Leave Reboot disabled.

Keep `AWS_LIFECYCLE_ENABLED=false`. The backend accepts only literal true or
false. True requires enabled AWS integration, development mode, loopback
binding, the infrapilot-dev SSO profile, verified account and us-west-2.
The switch controls application execution. IAM must enforce its own boundary.
Disabling execution leaves discovery independent. No production access,
IAM edits, RDS mutations or live validation are part of Task 014B.

Before any separately approved rollout, review the effective least-privilege
policy, account, resource ARNs, region and tag conditions. Include only
the approved ec2:StartInstances or ec2:StopInstances permission for exact
targets and actions. Restrict ec2:DescribeInstances and ec2:DescribeInstanceAttribute
as supported. No tagging, protection changes, termination or unrelated
mutation authority is needed. Keep the existing discovery policy separate.
Positive DryRunOperation results do not verify negative IAM boundaries,
RDS permissions or access to the stop-protection attribute. Require independent
review of denied cases and recovery before live testing.

The [client factory](../../apps/backend/src/integrations/aws/aws.clients.ts)
pins one temporary SSO credential set for the request. Both preflight passes
verify STS account and assumed role. Each uses a single-ID
[DescribeInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeInstances.html)
and requires exactly one reservation and instance, matching OwnerId, ID,
a standard us-west-2 availability zone and the exact existing tags. No
pagination or partial results are accepted. The mapper excludes terminated
instances. Reject Spot, nonstandard instance lifecycle, indicated service
management and Auto Scaling group tags. These indicators cannot detect
every external controller. Only tag and assign independently verified
standalone instances. All three actions conservatively require EBS roots,
matching state names and public low-byte state codes.

| SDK action | Required current state and checks |
| --- | --- |
| [StartInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_StartInstances.html) | stopped (80). Starting can incur compute charges. |
| [StopInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_StopInstances.html) | running (16). [DescribeInstanceAttribute](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeInstanceAttribute.html) must return the same ID and disableApiStop explicitly false. Denial or missing evidence blocks execution. No force, hibernation or shutdown bypass. |
| [RebootInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_RebootInstances.html) | running (16). Acknowledgement means the reboot was queued. A hard reboot is possible. |

The SDK builds only InstanceIds with one validated ID. Reads keep the
existing two-attempt limit. Credential resolution and each inspection have
30-second bounds. The separate lazy mutation client uses maxAttempts 1,
3-second connection and 7-second request timeouts plus a 12-second abort
signal. Automatic retries after an interrupted reboot could reboot the same
machine twice. Abort cannot retract a request already received.

Require single-attempt HTTP 200 metadata with a provider request ID. Start
and Stop also require one matching change from stopped to pending or running
to stopping. The installed v3 reboot command exposes only metadata.
Only recognized EC2 client rejections with a single-attempt 400/403 response
and request ID count as definitive. Treat unexpected shapes, server errors,
lost connections and timeouts as ambiguous. EC2 reads can be eventually
consistent. Checks and execution cannot be atomic across AWS and PostgreSQL.
See the [outcome and recovery design](../audit/README.md#ec2-completion-and-recovery).

## EC2 reconciliation reads

Keep `AWS_EC2_RECONCILIATION_ENABLED=false`. The backend accepts only literal
`true` and `false`. Enabling it requires AWS integration, loopback development,
the infrapilot-dev profile, expected account and us-west-2. It works with
execution disabled so existing operations can be observed independently.
Enabling execution alone never starts observation.

The observer pins temporary credentials per batch and uses only STS
GetCallerIdentity and EC2 [DescribeInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_DescribeInstances.html)
for each eligible target. It requires the same assumed-role identity checks,
reservation owner, exact single registered ID, standard regional zone and
unique ManagedBy=InfraPilot and Environment=Development tags as targeted
discovery. It needs no lifecycle IAM permission. Credential resolution and
each inspection have separate 30-second limits, STS has a 20-second limit
and reads use at most two SDK attempts. The observation budget can shorten
inspection. Cancellation stops waiting for credentials even if the SSO
provider finishes separately. Shutdown aborts active STS and EC2 reads.

See [EC2 state changes](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-lifecycle.html).
Start requires running (16) and Stop requires stopped (80), matching both
the name and low byte. EC2 reads are eventually consistent. One matching
observation suffices for this MVP and cannot establish readiness, exclusive
causation or lasting state. [RebootInstances](https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_RebootInstances.html)
queues a request. Running through a reboot cannot establish a new boot.

Before any separately approved live test, confirm the actual runtime grants,
negative IAM boundaries, stop attribute access, standalone targets, reviewed
recovery authority and owner approval. Live reboot testing remains blocked
pending independent boot evidence and a reviewed resolution mechanism.

## RDS lifecycle safety

Keep `AWS_LIFECYCLE_ENABLED=false` and `AWS_RDS_RECONCILIATION_ENABLED=false`.
Only exact lowercase true or false values are accepted. Both switches require
AWS integration, local development, loopback binding, infrapilot-dev temporary
SSO credentials, expected account and us-west-2. Enabling the shared execution
switch requires an initialized matching observer for Start and Stop.
Both Reboot routes also require their own provider flag, off by default.
Neither observer enables execution. The RDS observer can operate by itself.

[DescribeDBInstances](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DescribeDBInstances.html)
resolves a single name before dispatch and uses a dbi-resource-id filter
during reconciliation. Both paths verify STS, the exact immutable identity
or requested name, a matching account/region/name ARN, standard regional
zone and unique ManagedBy=InfraPilot and Environment=Development tags.
Missing, competing or inconsistent scope information fails closed.

### RDS subnet placement (014I.2A)

AWS documents [SubnetOutpost](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_Subnet.html)
as optional. The [Outpost](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_Outpost.html)
structure has one documented field, an optional ARN. AWS does not guarantee
that an empty object proves regional placement. Gate A observed four empty
objects. InfraPilot treats an omitted field or a plain empty object as no
Outpost indicator, subject to the independent regional AZ and eligibility
checks. The AZ must be a string matching a standard us-west-2 zone.

The [shared target lookup](../../apps/backend/src/integrations/aws/rds/rds.service.ts)
checks every supplied subnet for capability evaluation, both preflight
reads and immutable-ID observation. Any populated Outpost object, including
an invalid ARN or unknown field, blocks the target. Nulls, non-object markers
and malformed subnet containers also block it. An omitted optional
[subnet group or subnet list](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_DBSubnetGroup.html)
retains the prior behavior. A supplied list must be nonempty.

The MVP supports standalone Single-AZ PostgreSQL only. MultiAZ must be
explicitly false. Exclude clusters, Aurora, RDS Custom, replica sources
and targets, conflicting managed configuration indicators and pending
rename or Multi-AZ enablement. These deliberately conservative limits
are narrower than AWS support. The existing inventory scope is unchanged.

| SDK command and AWS API | Source status | Expected acknowledgement status | Completion evidence |
| --- | --- | --- | --- |
| [StartDBInstanceCommand](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_StartDBInstance.html) | stopped | starting | available |
| [StopDBInstanceCommand](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_StopDBInstance.html) | available | stopping | stopped |
| [RebootDBInstanceCommand](https://docs.aws.amazon.com/AmazonRDS/latest/APIReference/API_RebootDBInstance.html) | available | rebooting | Persisted command evidence then same immutable ID available |

Only the verified DBInstanceIdentifier is sent. No ForceFailover,
DBSnapshotIdentifier, modification, cluster, snapshot or deletion operation
is available. Reject all other source states. The service pins a single
temporary credential set per request. Reads allow two attempts with separate
30-second credential and inspection bounds and a 20-second STS cap. The
lazy mutation client allows one attempt with 3-second connect, 7-second
request and 12-second abort limits. Aborting cannot retract a command.

The application conservatively requires one HTTP 200 attempt, a provider
request ID, the matching name, immutable ID, ARN and expected transition
in the returned DBInstance. The audit layer stores only UUID-shaped provider
IDs. Unexpected acknowledgement shapes, transport loss, timeouts and server
faults leave the outcome uncertain. Recognized single-attempt client
rejections with matching response metadata can record FAILED.

[Stopping an instance](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_StopInstance.html)
is temporary. RDS automatically starts it after seven consecutive stopped
days. Provisioned storage, applicable IOPS and backup storage charges
continue. Public IPv4 charges may also apply. A completed Stop receipt
remains historical after an automatic restart.
[Starting](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_StartInstance.html)
can take minutes or hours.
[Rebooting](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_RebootInstance.html)
interrupts database service and can apply pending parameter changes.

Before separately approved live testing, review effective rds:DescribeDBInstances,
the approved rds:StartDBInstance or rds:StopDBInstance permission,
resource ARNs, tag conditions and explicit negative cases. Restrict renames,
replacement and competing automation independently. Verify both providers'
IAM exposure, the database grants, outage window, costs, SSO session lifetime
and owner recovery plan. EC2 dry runs do not validate RDS IAM. Live reboot
testing remains blocked pending frontend and recovery review.
