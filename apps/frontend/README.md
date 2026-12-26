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
A successful result can have zero matching rows. Recent activity explains
that history awaits audit logging. Lifecycle operations remain disabled.

## Lifecycle controls

Start, Stop and Reboot stay disabled for every user. The inventory API
does not report which actions the backend allows on a specific resource.
[verifiedActions](src/lib/lifecycleAvailability.ts) therefore returns an
empty list. Neither an administrator role nor enabling the backend switch
alone unlocks these buttons. There is no browser override.

Offline tests supply actions through a test spy and mock HTTP. They exercise
the following behavior in [LifecycleControls](src/components/LifecycleControls.tsx)
and the [session provider](src/hooks/useLifecycle.tsx).

- An ACTIVE ADMIN or OPERATOR needs both service read and exact action
  permissions. A VIEWER alone cannot act. Only Development in us-west-2
  qualifies. Start requires `stopped`. Stop and Reboot require EC2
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
- An accepted request triggers an inventory refresh. An observed state
  cannot prove completion. Pending, accepted and uncertain outcomes lock
  that resource across dashboard navigation for the current session.
  Receipts are held in memory and disappear on reload or sign-out.
  There is no operation status endpoint. If the outcome is uncertain,
  give the verified request ID, when available, to an administrator for
  [recovery](../../docs/audit/README.md) before any further action.

### Receipts and visibility

The [client contract](../../docs/api/README.md#task-014d-client-contract)
distinguishes a stored receipt from a new acknowledgement. The browser
shows completion only on a matching `SUCCEEDED` receipt. Only `SUCCEEDED`
and `FAILED` release the local lock. A denial, a conflict, disabled execution
or an unavailable service without a terminal receipt conservatively leaves
the card locked. A 401 expires the session. An interrupted or invalid response
shows uncertainty. Raw transport, AWS and database errors are never displayed.

On acceptance or verified success, the existing inventory hook refreshes
the affected service. If a read is active it queues one subsequent read.
Normal visibility and access restrictions still apply. No polling loop
tracks operations. The optional backend observers reconcile only accepted
Start and Stop requests. Even if they record success, this client cannot
read the updated record. Reboot requires independent evidence. An unchanged
running or available state cannot establish that a restart occurred.

The session retains receipts by service and public identifier. Feedback
appears only while the matching card is visible. A failed inventory read,
loss of assignment or an RDS rename can hide it. A reused database name
cannot establish immutable identity. A reload, logout, expiry, token or
identity change discards local state and ignores late responses. Separate
tabs do not share locks, keys or receipts. The persistent backend reservation
protects unresolved audit records across users and tabs. Missing feedback
never establishes that it is safe to resubmit.

### Verify Task 014D with execution disabled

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
   should issue inventory GETs and no lifecycle POSTs. Sign out and confirm
   that inventory disappears. Never copy headers or tokens, bypass disabled
   controls or submit a live request to test the switch.

Before any live lifecycle test, obtain separate approval for the
[capability contract](../../docs/api/README.md#proposed-capability-contract-for-owner-review),
implement and verify it, review [IAM and resource prerequisites](../../docs/aws/README.md#ec2-lifecycle-prerequisites)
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
   Check All environments and any returned environment. Expect **Read only**,
   no sample rows or alerts and an audit logging placeholder.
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
