# Activity history

GET /api/v1/activity reads PostgreSQL operation summaries. It returns the latest
status per request, not a transition stream. A valid Cognito access token and
active application profile are required. Responses use Cache-Control: no-store.

The permission catalog accepts one colon. The proposed activity:read:all maps
to `activity:readall` for ADMIN. Activity:read:own maps to `activity:readown`
for OPERATOR and VIEWER. Every page rechecks the current role grant, service
read permission, actor scope, assignment, account and region in one query.
ADMIN can see other actors only on individually assigned resources. This
does not change the owner-only operation status and recovery endpoints.

| Optional parameter | Accepted values |
| --- | --- |
| resourceType | EC2 or RDS |
| action | Start, Stop or Reboot, case insensitive |
| status | REQUESTED, IN_PROGRESS, ACCEPTED, SUCCEEDED, FAILED or UNKNOWN |
| search | Literal case-insensitive substring of display name or request UUID. Use 1–64 ASCII letters, digits, spaces, dots, underscores or hyphens, starting with a letter or digit. |
| from, to | UTC timestamps such as 2026-12-27T00:00:00Z with optional three-digit milliseconds. Inclusive start and exclusive end on requestedAt. |
| limit | 1–100, default 20 |
| cursor | Copy the previous nextCursor with unchanged filters. |

Unknown or repeated keys and malformed values return 400. Authentication
failure returns 401, missing profile or base grants 403, and unavailable
history 503. A resource outside the authorized scope yields no matching rows.

The result contains `items` ordered by requestedAt and requestId descending,
and `nextCursor` (null at the end). The cursor is a position, never proof of
access. There are no counts. Historical rows may change status between reads.
Actor labels are relative to the caller. Roles reflect the operation snapshot.
Current writers omit the optional name snapshot. Missing or unsupported names
use the service plus the last six characters of the registered resource ID.
These labels may collide. Use requestId for the operation reference.
Error categories are derived from FAILED and UNKNOWN without reading raw errors.

## Rollout after approval

The old backend rejects unknown permission codes. During an approved maintenance
window with no unresolved operations, load the compatible build before applying
the grants. Until migration, the new endpoint denies access. Keep existing
service configuration and check the target and pending migration list before
deployment. Only 20261228000000_activity_history should be pending.

```powershell
Set-Location D:\infrapilot
pnpm db:migrate:status
# Only after approval and the checks above
pnpm db:migrate:deploy
pnpm db:migrate:status
pnpm db:check
Invoke-RestMethod http://127.0.0.1:4000/api/v1/health
```

In a signed-in local dashboard session, verify GET /api/v1/activity?limit=1
with the normal Bearer header. Check no-store, current assignment visibility
and any next cursor. Never paste a token into documentation or shell history.

Run the isolated integration suite from apps/backend with
`node --import tsx --test tests/activity.integration.ts`. It requires Docker
Desktop Linux with postgres:17 already present. It creates a disposable container
with temporary memory storage, applies migration SQL there and queries through
the restricted application role. It never reads application connection strings.
