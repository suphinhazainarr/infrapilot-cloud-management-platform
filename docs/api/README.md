# Resource API

## Read-only inventory

Use one `Authorization: Bearer <Cognito access token>` header. The server
ignores client-supplied identity, account, region, role and assignment hints.
No query parameters or request body are required.

| GET path | Required permission | Returned objects |
| --- | --- | --- |
| `/api/v1/resources/ec2` | `ec2:read` | Assigned eligible EC2 instances |
| `/api/v1/resources/rds` | `rds:read` | Assigned eligible standalone RDS instances |

The [router](../../apps/backend/src/modules/resources/resource.routes.ts)
authenticates the token, resolves the ACTIVE profile and checks the service
permission. The [service](../../apps/backend/src/modules/resources/resource.service.ts)
reads explicit assignments for that profile on every request. ADMIN follows
the same checks. Only nonempty grants can trigger discovery. With AWS disabled
the repository checks for assignment existence by service without returning
identities. An existing assignment then requires a 503.

Discovery uses [local SSO and STS](../aws/README.md) before reading inventory
in us-west-2. The existing service filters enforce both `ManagedBy=InfraPilot`
and `Environment=Development` plus service-specific eligibility. The server
intersects results with [assignments](../resources/README.md) by verified
account, region, type and stable ID before projecting fields or counting.
No registrations, assignments or lifecycle actions occur on these routes.

## Successful responses

HTTP 200 returns JSON with `resources` (array), `count` (length of that array)
and `fetchedAt` (UTC ISO 8601 string at successful discovery completion).
With no assignments the server skips AWS and returns exactly

```json
{"resources":[],"count":0,"fetchedAt":null}
```

When discovery succeeds but the intersection is empty, the same empty array
and zero count come with a real timestamp. That timestamp describes retrieval,
not resource state changes. An AWS failure never returns partial pages.

The [public mappers](../../apps/backend/src/modules/resources/resource.dto.ts)
always include the following keys. Missing optional values are JSON null.
Both services return `region` and `environment` as strings and `availabilityZone`
as a nullable string. Environment comes from the required tag.

| Additional EC2 fields | JSON type |
| --- | --- |
| `instanceId` | string |
| `name`, `instanceType`, `state`, `privateIpAddress` | string or null |
| `launchTime` | ISO 8601 string or null |

| Additional RDS fields | JSON type |
| --- | --- |
| `dbInstanceIdentifier`, `engine` | string |
| `engineVersion`, `dbInstanceClass`, `status` | string or null |
| `allocatedStorageGiB` | number or null |
| `multiAz`, `publiclyAccessible` | boolean or null |
| `instanceCreateTime` | ISO 8601 string or null |

The EC2 Name tag and private IP are visible to authorized readers. Treat
these values as sensitive and display names as plain text. RDS authorization
uses immutable DbiResourceId internally. No raw tags, account fields, ARNs,
database endpoints, stable RDS IDs or SDK responses are included.

## Errors and limitations

All resource responses use `Cache-Control: no-store`. Errors use a single
`error` string, for example `{"error":"Resources unavailable"}`.

| HTTP | Error | Reason |
| --- | --- | --- |
| 401 | Unauthorized | Missing or invalid access token. Includes Bearer challenge. |
| 403 | Forbidden | Missing or disabled profile, insufficient permission or denied assignment lookup |
| 503 | Authentication unavailable | Token verifier unavailable |
| 503 | Application access unavailable | Profile or RBAC storage unavailable |
| 503 | Resources unavailable | Assignment lookup failure, disabled discovery when needed, invalid profile selection, SSO, STS, timeout or inventory failure |
| 500 | Internal server error | Unexpected application failure |

The server logs service, time, pseudonymous actor when known and HTTP outcome
to the console. These records are not durable audit storage. RBAC, assignment
and discovery reads can race with changes. A revocation affects subsequent
requests but cannot retract a response already in flight. Discovery can
enumerate a wider inventory inside the backend. Keep discovery permissions narrow.
Production integration remains disabled. EC2 and RDS execution share a separate opt-in.

## Manual verification

Run `pnpm dev:backend` locally. Without credentials the following checks
require no AWS calls. Expect 401, a Bearer challenge, no-store and a generic
error on each resource path. Health should return 200.

```powershell
curl.exe -i http://127.0.0.1:4000/api/v1/resources/ec2
curl.exe -i http://127.0.0.1:4000/api/v1/resources/rds
curl.exe -i http://127.0.0.1:4000/api/v1/health
```

Use `pnpm test:backend` now for authenticated route checks with locally
signed test tokens, mocked JWKS, database and AWS clients. The [frontend client](../../apps/frontend/src/lib/api/resources.ts) validates
the public contracts and replaces inventory on success and clears affected rows on failure.
Follow the [owner checklist](../../apps/frontend/README.md#owner-verification) for live browser checks.
After separate approval for real AWS reads, review the SSO profile and
account, sign in normally and use the dashboard's in-memory session.
Check response status, authorized fields and counts against independently
verified assignments. Use an existing unassigned test profile to confirm
the null timestamp case. Avoid viewing or copying authorization headers,
exporting network captures, recording tokens or putting tokens in URLs,
shell history or browser storage. Sign out after verification.

## EC2 lifecycle

The [POST router](../../apps/backend/src/routes/ec2.lifecycle.routes.ts)
uses the same Cognito Bearer access token, ACTIVE profile and no-store
response policy as inventory. Lifecycle execution defaults to disabled.
Only registered and individually assigned EC2 targets qualify.

| Method and path | Permission | Action |
| --- | --- | --- |
| POST /api/v1/resources/ec2/:instanceId/start | ec2:start | EC2_START |
| POST /api/v1/resources/ec2/:instanceId/stop | ec2:stop | EC2_STOP |
| POST /api/v1/resources/ec2/:instanceId/reboot | ec2:reboot | EC2_REBOOT |

Use an EC2 instance ID with 8 or 17 lowercase hex digits following `i-`.
Require exactly one `Idempotency-Key` header containing a UUIDv4 for this
actor and intent. Require Content-Type application/json and exactly the
following body, allowing JSON whitespace. The 100 KB limit still applies.
Reject query strings, duplicate properties, additional options, client scope
or actor fields, missing confirmation and false confirmation.

```json
{"confirmed":true}
```

Confirmation expresses intent. The server independently checks permission,
assignment, scope, state and protection. The [frontend controls](../../apps/frontend/README.md#lifecycle-controls)
remain disabled until the backend supplies authenticated per-resource action
availability. The offline confirmation flow sends one request per confirmed
intent. Never schedule retries from inventory polling.

```mermaid
flowchart TD
    A[Authenticate and check ACTIVE profile and exact permission] --> B[Validate ID, key, confirmation and switch]
    B --> C[Check assignment and actor-scoped key]
    C -->|Matching replay| D[200 existing summary]
    C -->|New| E[STS and targeted EC2 checks]
    E --> F[Insert REQUESTED or resolve unique conflict]
    F -->|New row only| G[Atomic claim IN_PROGRESS]
    G --> H[Repeat AWS checks and database authorization]
    H -->|Failed checks| I[Record pre-dispatch failure]
    H -->|Eligible| J[Send one EC2 command once]
    J --> K[Record ACCEPTED, FAILED or UNKNOWN]
    K -->|Write uncertain| L[503 with correlation ID, no retry]
```

### Responses

Example 202 acknowledgement for a synthetic instance:

```json
{"requestId":"42eefa1c-1a9d-40c9-b583-e74dffbf6bf4","instanceId":"i-01234567","action":"EC2_START","status":"ACCEPTED"}
```

The receipt omits updatedAt because the existing audit DTO does not expose
it. Never substitute the HTTP response time for the persisted update time.

| HTTP | Meaning |
| --- | --- |
| 200 | Same authorized actor, key, target and action. Returns the stored status without claiming or dispatching, even for REQUESTED, IN_PROGRESS, FAILED or UNKNOWN. |
| 202 | New AWS acknowledgement was durably recorded. Completion remains unverified. |
| 400 | Invalid ID, idempotency header, query or body. Oversize requests can return 413. |
| 401 | Missing or invalid Cognito access token. |
| 403 | Inactive profile or insufficient application permission. |
| 404 | Unassigned, missing or ineligible identity. No other user's receipt is returned. |
| 409 | State or configuration conflict, key reuse for changed intent, busy resource or claim conflict. A definitive provider rejection returns a FAILED receipt and a safe error. |
| 503 | Disabled execution, unavailable dependency or uncertain outcome. |

Example 503 when the post-dispatch write cannot be confirmed:

```json
{"error":"Outcome uncertain. Do not retry.","requestId":"42eefa1c-1a9d-40c9-b583-e74dffbf6bf4"}
```

A successfully recorded ambiguous response also includes instanceId, action
and status UNKNOWN. A disconnect or missing response proves nothing about
execution. Stop, retain the key and correlation ID privately, and request
controlled review. Do not retry automatically or submit a different key.
Only an authorized same-key replay can retrieve an existing receipt through
these routes. No public audit lookup is provided.

### Completion after HTTP 202

The optional [internal observer](../audit/README.md#ec2-completion-and-recovery)
checks persisted accepted Start and Stop requests every 15 seconds in small
batches. SUCCEEDED means running after Start or stopped after Stop was
observed on the verified target. The reservation then clears. After ten
minutes without proof, UNKNOWN retains it. Reboot stays ACCEPTED pending
independent evidence. Only the existing authorized same-key replay can
return an updated receipt while execution is enabled. Never resubmit a
missing or uncertain request as a status check. No new audit, retry or
unlock API exists.

## RDS lifecycle

The [RDS router](../../apps/backend/src/routes/rds.lifecycle.routes.ts)
uses the same execution switch, access token, exact confirmation and no-store
policy as EC2. Only an ACTIVE ADMIN or OPERATOR with the matching permission
and assignment to the current immutable database ID may proceed.

| Method and path | Permission | Action | Required status |
| --- | --- | --- | --- |
| POST /api/v1/resources/rds/:dbInstanceIdentifier/start | rds:start | RDS_START | stopped |
| POST /api/v1/resources/rds/:dbInstanceIdentifier/stop | rds:stop | RDS_STOP | available |
| POST /api/v1/resources/rds/:dbInstanceIdentifier/reboot | rds:reboot | RDS_REBOOT | available |

Supply the canonical lowercase name (1 to 63 ASCII letters, digits or
hyphens, starting with a letter, no adjacent or trailing hyphens).
Require a Cognito access token in the Bearer Authorization header, exactly
one UUIDv4 Idempotency-Key and Content-Type application/json. The only
accepted body, apart from JSON whitespace, is `{"confirmed":true}`.
Reject query parameters, duplicate properties, ForceFailover, snapshot
names, client identity or scope fields and all other extras.

Example synthetic HTTP 202 receipt for an acknowledged request

```json
{"requestId":"42eefa1c-1a9d-40c9-b583-e74dffbf6bf4","dbInstanceIdentifier":"demo-pg","action":"RDS_START","status":"ACCEPTED"}
```

The [response codes](#responses) and uncertainty rules above apply.
Malformed input returns 400, authentication failure 401, insufficient
permission 403, unassigned or unsupported targets 404, state, key or lock
conflicts 409 and disabled execution, dependency failures or uncertain
outcomes 503. A matching authorized replay returns 200 with the stored
status after resolving the current name and assignment again. Never create
a new key to bypass a reservation. Receipt identity follows the immutable
registration. A renamed database requires its current name. The response
omits the internal resource ID, ARN, actor, provider output and timestamps
unavailable in the audit DTO.

The confirmation dialog identifies the database and explains the relevant
[outage, cost or restart risk](../aws/README.md#rds-lifecycle-safety).
See the [reboot limitation](../audit/README.md#rds-completion-and-recovery).

## Task 014D client contract

The [client](../../apps/frontend/src/lib/api/lifecycle.ts) implements the six
POST routes above. The UI currently has no authenticated evidence to enable
any of them. Tests exercise confirmation with a test-only capability spy.
No request is made to discover availability by attempting a mutation.

The client accepts a receipt only for the submitted service, identifier and
action, with a UUIDv4 request ID and an allowed status for the HTTP code.
The request ID comes from the audit record. It differs from the client's
idempotency key and the private AWS request ID. A 200 may carry any of
`REQUESTED`, `IN_PROGRESS`, `ACCEPTED`, `SUCCEEDED`, `FAILED` or `UNKNOWN`.
A 202 must carry `ACCEPTED`. No status lookup or POST replay runs in the UI.

The following are the recognized error bodies. Only the mapped guidance
and a validated correlation ID, when present, reach the user.

| HTTP | Exact `error` values | UI handling |
| --- | --- | --- |
| 400, 413, 415 | `Invalid request` or `Bad request` (400), `Request body too large` (413), `Unsupported media type` (415) | Explain validation failure |
| 401 | `Unauthorized` | Expire the current session on the status code alone |
| 403, 404 | `Forbidden` (403), `Resource unavailable` (404) | Explain denial or loss of resource access |
| 409 | `Instance ineligible`, `Operation conflict`, `Idempotency conflict` | Distinguish state, reservation and intent conflicts |
| 409 | `Operation rejected` with matching `FAILED` receipt | Show definitive provider rejection |
| 500, 503 | `Internal server error` (500), `Authentication unavailable`, `Application access unavailable`, `Operation unavailable` (503) | Request administrative review |
| 503 | `Lifecycle disabled` | Explain that actions are disabled |
| 503 | `Outcome uncertain. Do not retry.` with request ID, optionally a full `UNKNOWN` receipt | Preserve uncertainty and block further actions |

Unexpected status/body combinations, mismatched receipts, invalid JSON and
transport interruptions leave the outcome unverified. The browser never
renders raw error text or assumes the provider rejected such a request.

### Proposed capability contract for owner review

**Proposal only. No API changes in 014D.** Add one field to each authorized
row of the existing authenticated, no-store `GET /api/v1/resources/ec2` and
`GET /api/v1/resources/rds` responses. This example shows the additional
field for a running instance with only one verified action available.

```json
{"lifecycleActions":["stop"]}
```

Use a unique array of lowercase `"start" | "stop" | "reboot"` values.
An empty array means no action is available. Omitted, malformed or stale
data grants nothing. The server computes this list per caller and assigned
resource using execution availability, current role and grants, development
scope, target eligibility and absence of unresolved reservations across
actors. Suppress actions with incomplete evidence. Do not disclose other
actors, reservations, credentials, account IDs or switches. Keep inventory
readable when capability checks are unavailable. Repeat all checks on POST.

Inventory alone lacks evidence such as EC2 root device, management and stop
protection, RDS immutable identity and pending configuration checks, and the
audit reservation. An execution flag alone cannot supply it. Review the
extra read cost before attaching these checks to scheduled inventory.

**Optional receipt lookup, also subject to owner approval.** To show verified
completion without resubmission, propose `GET /api/v1/operations/:requestId`
with a UUIDv4 path parameter, Cognito Bearer authentication and no-store.
Return 200 with the existing receipt shape for the original actor only,
after rechecking ACTIVE status, current read and action grants and assignment
to the same immutable registration. Return 400 for invalid syntax, 401 for
invalid authentication, 403 for inactive or insufficient access, a uniform
404 for missing, foreign or unassigned receipts and 503 for unavailable
dependencies. No history, mutation or unlock behavior. An ID-based lookup
alone cannot restore a lost ID, find another tab's operation or prove a reboot.

## Offline owner verification

Keep `AWS_LIFECYCLE_ENABLED`, `AWS_EC2_RECONCILIATION_ENABLED` and `AWS_RDS_RECONCILIATION_ENABLED` false. From the repository root run only offline checks:

```powershell
pnpm db:validate
pnpm typecheck:backend
pnpm build:backend
pnpm test:backend
pnpm typecheck:frontend
pnpm build:frontend
pnpm --filter @infrapilot/frontend test
git diff --check
git status --short
```

The [lifecycle tests](../../apps/backend/tests/ec2.lifecycle.test.ts) run a
loopback Express server with locally signed tokens, mocked JWKS, an in-memory
repository and injected SDK doubles. The SDK retry test uses a fake request
handler. No login, real AWS calls, deployment or database writes are needed.
These tests cannot establish PostgreSQL concurrency or effective IAM grants.
No live POST or repeated live test is approved. Review the
[prerequisites](../aws/README.md#ec2-lifecycle-prerequisites) and
[recovery requirements](../audit/README.md#ec2-completion-and-recovery) first.
