# InfraPilot resource pages

[Overview](src/pages/OverviewPage.tsx) mounts one [useResources](src/hooks/useResources.ts)
per service. Permitted reads run concurrently and finish independently.
The protected routes `/ec2` and `/rds` share [ResourcePage](src/pages/ResourcePage.tsx)
and mount only their own service. The dashboard header's independent health
check verifies Express liveness only.

## Overview totals

The environment filter uses only values returned in successful collections.
The current AWS policy admits Development only. Filtering happens before
counting and pagination. The table links names or identifiers to their
service page and displays the actual state, environment and region.
[Shared classification](src/lib/resourceStatus.ts) counts EC2 `running`
and RDS `available` as active. Only `stopped` counts as stopped. All other
values, including transitions, failures and missing states, are other.
Missing states display as **Unknown**.

A dash means that service has no successful result. Partial totals identify
the service included. With neither service available, totals are withheld.
A successful result can have zero matching rows. Recent activity links pending work
to the service cards. The overview does not show an audit history.

## Lifecycle controls

The dashboard validates [lifecycle capabilities](../../docs/api/README.md#lifecycle-capabilities)
from authenticated inventory. [verifiedActions](src/lib/lifecycleAvailability.ts)
accepts only an enabled, idle decision with a valid reference. The action
list can contain start alone, stop, reboot or both stop and reboot in either
order. Missing, malformed or ambiguous evidence leaves
controls disabled. Inventory timestamps more than 60 seconds from browser
time cannot authorize an action. Eligibility expires 60 seconds after observation
and is checked again on confirmation. Refreshing, going offline or hiding the page invalidates
an open confirmation.

Task 016B adds [Reboot](../../docs/aws/reboot.md) to the same confirmation
and receipt flow. Both the control and POST client block EC2 Reboot even if
advertised. EC2 lacks trusted boot verification. RDS Reboot requires an
available database, rds:reboot and explicit, fresh authorization for reboot.
The backend omits denial reasons, so the UI cannot distinguish a disabled
feature from every other reason an otherwise eligible action was withheld.
Review the connection outage warning before confirming. Keep both flags off
until separately approved.

- An ACTIVE ADMIN or OPERATOR needs both service read and exact action
  permissions. A VIEWER alone cannot act. Only Development in us-west-2
  qualifies. Start requires `stopped`. Stop requires EC2
  `running` or RDS `available`. RDS also requires PostgreSQL and explicit
  Single-AZ configuration. Unknown or transitional states disable all
  actions. The backend independently enforces assignment and eligibility.
- The dialog shows the target, action and risks. Cancel receives focus
  first. A change to the displayed resource dismisses the dialog.
- Explicit confirmation locks the target synchronously. The [client](src/lib/api/lifecycle.ts)
  generates one UUIDv4 idempotency key with `crypto.randomUUID()` and sends
  one same-origin POST with the in-memory access token, JSON confirmation
  and no redirects or caching. The 210-second deadline allows time for
  credential loading, two 30-second inspections, authentication, database
  work and a single 12-second dispatch. No automatic retry or replay occurs.
  Leaving the page or aborting a browser request cannot undo an operation.
- The authenticated [operation clients](src/lib/api/operations.ts) validate
  [status and recovery responses](../../docs/api/README.md#operation-status-and-recovery).
  At sign-in or reload, actions wait for a complete unresolved list.
  Failure or truncation locks actions until a new session check or reload.
  Recovered Reboot reservations block additional actions. Only a verified
  SUCCEEDED receipt establishes completion. Running or available alone is insufficient.

### Receipts and visibility

The [tracker](src/lib/operationTracker.ts) matches the service and the
actor-specific resourceRef. An RDS rename preserves the match. A replacement
with the same name has a different reference. Only matching resource cards
display feedback. Inventory always displays the last observed provider state.

REQUESTED, IN_PROGRESS, ACCEPTED and UNKNOWN reserve the target.
UNKNOWN stops polling and requires investigation. For the first three
statuses, a single session queue schedules a GET five seconds after each
successful read. Hidden or offline tabs cancel active reads and resume
them when visible and online. Each operation GET has a 12-second timeout. Temporary errors back off for 10, 20 and 40 seconds. Four consecutive
failures, 120 attempts or ten minutes pause tracking without unlocking.
Only a verified SUCCEEDED or FAILED receipt releases a tracked reservation.
Acceptance and terminal results trigger a new inventory request. An older
in-flight read cannot authorize another action. Leaving the service page
defers its next inventory read until that page or Overview mounts.

After an interrupted or unverifiable POST, one additional unresolved GET
looks for a matching reservation and triggers an inventory refresh. A known
request ID must also match. Missing feedback cannot establish failure.
Do not resubmit an uncertain intent. Ask an administrator to investigate
using the verified request ID if available. A lost response without a
persisted receipt cannot be recovered after reload. Browser storage is
never used for receipts or keys. Tabs have independent in-memory state.
Backend reservations and mutation checks remain authoritative.

A 401 expires the session. A denial, a missing tracked receipt, loss of a
tracked assignment or inconsistent resource correlation clears private
feedback and locks actions across the dashboard. Sign out and sign in again
to recheck access. Logout and identity or token changes cancel in-flight
reads and discard local state. Cancelling a POST cannot undo dispatch.

### Verify Task 014H with execution disabled

1. Leave lifecycle execution and both reconciliation switches off. Keep
   actual environment files, IAM and the database unchanged.
2. Run `pnpm --filter @infrapilot/frontend test` offline. The
   [client tests](tests/lifecycle.test.ts) and [dashboard tests](tests/resources.test.tsx)
   exercise mocked confirmations, responses, refresh and session changes.
3. For a browser check, use only an already authorized read-only session
   with approved inventory access. Skip this step without that access.
   Visit both resource pages at narrow and desktop widths. Check that
   Start, Stop and Reboot are disabled for every card, including for ADMIN.
   Verify that keyboard navigation reaches Refresh and skips disabled buttons.
4. Inspect only request paths and methods. Manual and scheduled refresh
   should issue inventory GETs and no lifecycle POSTs. Expect an unresolved
   GET on entry and status GETs for active operations other than UNKNOWN. Sign out and confirm
   that inventory disappears. Never copy headers or tokens, bypass disabled
   controls or submit a live request to test the switch.

Before any live lifecycle test, review [IAM and resource prerequisites](../../docs/aws/README.md#ec2-lifecycle-prerequisites)
and agree on evidence and recovery procedures for both services. Live
execution needs explicit owner authorization.

## Access and retrieval

[RequireAuth](src/auth/RequireAuth.tsx) validates the current session and
checks `/api/v1/users/me`. An ACTIVE profile passes its string permissions
through the router outlet. A missing list grants nothing. A malformed list
fails the profile check. No role implies a read permission.

[useResources](src/hooks/useResources.ts) requires `ec2:read` or `rds:read`
before dispatch. The [client](src/lib/api/resources.ts) makes a same-origin
GET to the [public resource API](../../docs/api/README.md) through Vite.
Only the in-memory access token goes in the Bearer header. Requests reject
redirects, bypass caches and time out after 60 seconds to allow for the
backend's 30-second discovery deadline plus authentication and database work.

The client validates the envelope, count, UTC timestamps and service fields.
Only public fields are retained. Missing optional values display as
**Not reported**. An unnamed instance uses its ID. Unknown states count
under **Other states**. Timestamps use browser local time. Counts come
from the returned resources and appear only after successful retrieval.

## Refresh and failures

The visible page reads on entry. After each successful response the hook
schedules one timeout per service using `RESOURCE_REFRESH_MS` (30 seconds).
**Refresh** and **Try again** start an immediate read and reset the timer.
Overview refreshes all readable services together. Controls are disabled
during requests. The last successful rows remain visible while refreshing
within the same session. A failed read removes that collection immediately.
**Last retrieved** uses the last successful discovery timestamp, in local
time. A successful empty result with a null timestamp means AWS was skipped.

- Hidden tabs cancel timers and abort reads. Returning to the tab rechecks
  expiry and resumes immediately, respecting any pending retry delay.
  Route changes, logout, expiry and permission loss cancel affected reads.
  Each identity, token and service has a separate request scope. Aborted
  responses cannot publish data or expire a replacement session. Initial
  dispatch waits for StrictMode cleanup. No inventory is persisted.
- A 401 expires the session. Missing read permission prevents dispatch.
  A 403 clears that service and stops its polling for this mount.
  The backend checks the active profile, permissions, assignments and
  discovery restrictions on every read. Revocation can take until the next
  read to appear. New permissions may require signing in again.
- A 503 can indicate backend dependencies or unavailable AWS integration.
  The API cannot always distinguish them. Network and timeout failures
  show connection guidance. Invalid payloads show a generic failure.
  After an error other than access denial or expiry, retry after 60, 120
  and 240 seconds, then pause until manual retry or remount.
- Each visible tab normally makes up to two scheduled GETs per minute per
  service, plus entry, resume and manual reads. Each can trigger STS and
  multiple paginated AWS calls. Multiple tabs and users increase throttling
  risk. Backoff limits automatic retries. Browser cancellation cannot
  guarantee work already received by the backend stops. All reads are
  non-mutating.

## Owner verification

Run from the repository root with the reviewed local configuration. The
following procedure contacts live services and is for the authorized owner.

1. Run `pnpm db:status`. If the existing PostgreSQL service is stopped,
   run `pnpm db:up`. Check connectivity with `pnpm db:check`.
2. Review the [AWS profile](../../docs/aws/README.md). Verify the session
   with `aws sts get-caller-identity --profile infrapilot-dev --region us-west-2`.
   If expired, run `aws sso login --profile infrapilot-dev` and check again.
   Privately confirm the approved account and assumed role. Stop on mismatch.
3. Confirm local development discovery is enabled for the approved account
   and region. Start `pnpm dev:backend` and then `pnpm dev:frontend` in a
   second terminal. Open http://localhost:5173.
4. In DevTools Network, leave Preserve log off. Filter by `/api/v1/` and sign
   in through Cognito. Check paths, methods, statuses and timing only.
   Do not open Headers, copy requests, export traces or paste tokens.
5. Check that `/api/v1/users/me` returned 200 before resource reads.
   If it returns 503, stop and review the [database guide](../../docs/database/README.md)
   for connectivity, migration status and runtime grants. Health alone
   cannot establish that profile lookup works.
6. Open **Overview**. Verify one 200 GET per permitted service. Compare the
   table and all five counts with authorized assignments and current states.
   Check All environments and any returned environment. Expect **Assigned resources**
   for operators or **Read only** for viewers. Recent activity points to the service cards.
7. Open **EC2 Instances**. Expect GET `/api/v1/resources/ec2` with 200.
   Compare the displayed instance ID, region and state with the authorized
   resource. Verify the summary matches the displayed cards.
8. Open **RDS Databases**. Expect GET `/api/v1/resources/rds` with 200.
   Compare the assigned database identifier, engine and current status.
9. On each inventory page use **Refresh** once. Confirm a single new 200 GET, updated
   retrieval time after discovery and disabled Start, Stop and Reboot buttons.
   On Overview expect one GET per permitted service on Refresh.
10. On each of the three pages, compare Network timing and retrieval times.
    Expect the next GET about 30 seconds after each successful completion.
    Hide the tab for over 30 seconds and verify the gap on return. Check
    that reads resume, then sign out and confirm no resource GETs for at
    least another 30 seconds. Clear the Network list. Never change an AWS
    resource to test polling.

For offline checks run `pnpm typecheck:frontend`, `pnpm build:frontend`
and `pnpm --filter @infrapilot/frontend test`. Tests use mocked HTTP and
OIDC sessions. They do not verify the live SSO session or browser layout.
