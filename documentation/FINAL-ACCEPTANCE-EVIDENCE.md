# CONTROLTOWER AI Final Acceptance Evidence

## Verified on 2026-12-16

- Canonical workspace: `backend/cap-service-phase20-race-resistant`
- Duplicate historical backend workspaces removed.
- Root one-command install/build/test scripts added.
- Dependencies restored from lockfiles.
- Backend npm audit: 0 vulnerabilities.
- Frontend npm audit: 0 vulnerabilities.
- Clean production-only dependency install: PASS; CAP and SQLite adapter resolve with `npm ci --omit=dev`.
- Frontend lint: PASS.
- Frontend production build: PASS.
- End-to-end request lifecycle: PASS.
- SAP simulator unit tests: 5 passed.
- Agent kill switch: PASS.

### Phase 20 security

- Concurrent isolated receipt test:
  - success count: 1
  - rejection count: 1
  - receipt row count: 1
  - SQLite integrity: `ok`
- Replay isolated receipt test:
  - first insert: success
  - duplicate JTI: rejected
  - receipt row count: 1
  - SQLite integrity: `ok`
- Role enforcement:
  - `UNPRIVILEGED_TEST_USER` approval action: HTTP 403
  - `UNPRIVILEGED_TEST_USER` execution action: HTTP 403
  - `UNPRIVILEGED_TEST_USER` receipt consumption action: HTTP 403
- Role-specific dashboard and API access:
  - Administrator: full dashboard and system-wide API access.
  - Approval Manager: Overview and Operations; approval records are limited to the assigned user or configured approval-role queue.
  - Execution Issuer: Overview and Operations; new requests are assigned by an Administrator, both authorization workflows require the authenticated issuer to match that assignment, and authorization records are filtered to that issuer.
  - Receipt Consumer: Overview and Operations; receipt-consumption records are filtered to the authenticated consumer.
  - Unprivileged user: personal Overview only; request reads/creation, approvals, execution authorizations and receipt records return HTTP 403.
  - Security Checks, Key Management, Audit Checkpoints, Backup & Recovery, and Alert History remain administrator-only; non-administrator dashboard responses contain no system-wide report, key, checkpoint, alert or USB data.
  - Missing issuer assignment on request creation: HTTP 400; attempts to change an existing assignment through the public API: HTTP 403; mismatches on manager-approved authorization, automatic authorization, and SAP execution: HTTP 403.
  - SQLite execution-assignment migration test: PASS; preserves legacy request data, exposes the new field through the Requests view, remains idempotent, and leaves legacy assignments null.
- Kill switch:
  - administrator suspension: HTTP 200
  - suspended-agent request creation: HTTP 403
  - suspension evidence: `SUSPENDED`
  - administrator reactivation: HTTP 200
  - reactivation restores agent and permission to `ACTIVE`
- Versioned policy engine:
  - policy: `POLICY-V1`
  - currency: `INR`
  - maximum amount: `100000`
  - approval threshold: `50000`
  - amounts through ₹50000: `ALLOW`
  - amounts above ₹50000 through ₹100000: `APPROVAL_REQUIRED`
  - amounts above ₹100000: `DENY`
  - focused policy-boundary unit tests: 3 passed
  - live CAP policy integration matrix: updated; rerun pending
  - policy evidence transaction binding: verified
- Structured AI proposal integration:
  - valid proposal: accepted
  - duplicate proposal ID: rejected
  - prompt-injection text: rejected
  - `execution_authorized=true`: rejected
  - approval/authorization argument fields: rejected
- Account authentication:
  - procurement manager: HTTP 200
  - execution issuer: HTTP 200
  - receipt consumer: HTTP 200
  - unprivileged test user: HTTP 200
- End-to-end governance workflow:
  - unprivileged simulator attempt: HTTP `403`
  - policy: `APPROVAL_REQUIRED`
  - risk: `HIGH`, score `60`
  - control: `APPROVAL_REQUIRED`
  - assigned Approval Manager review details: asserted by the updated E2E test; live rerun pending
  - approval: `APPROVED`
  - authorization: `AUTHORIZED`
  - SAP-compatible simulator execution: `SIMULATED`
  - simulator replay: `REPLAY_DETECTED`
  - receipt consumption: `CONSUMED`
  - replay: `REPLAY_DETECTED`
- Versioned policy engine:
  - default policy: `POLICY-V1`
  - currency: `INR`
  - maximum amount: `100000`
  - approval threshold: `50000`
  - isolated ₹90000/₹80000 policy test: PASS
  - policy evaluation evidence row: persisted and transaction-bound

### Backend

- CAP database and service models compiled successfully to CSN.
- Native backend started on port 4004.
- Authenticated CAP metadata endpoint returned HTTP 200.

### Frontend

- ESLint passed.
- Vite production build passed.
- Frontend action-result tests: 5 passed, including HTTP-200 invalid-receipt/proposal rejection and completed governance `DENY` outcome handling.
- Frontend preview returned HTTP 200.
- Authenticated OData metadata request through the Vite proxy returned HTTP 200.

### Deployment

- Docker Compose configuration was generated and validated.
- Backend and frontend Dockerfiles and proxy configuration are present.
- Container startup could not be executed because Docker Desktop/Linux Engine is unavailable on this machine.
- Docker configuration was validated after removing private keys and database contents from the image build context; local key material is mounted read-only at runtime.
- Frontend credentials are held only in memory and are not injected through Vite build variables.

## Remaining external production gates

1. Configure IAS trust and assign XSUAA role collections in the BTP tenant.
2. Provision HANA and verify backup, recovery and high-availability requirements.
3. Provision signing keys and service credentials through approved managed services.
4. Build and deploy the MTA in the target tenant; run acceptance and failure-recovery tests.
5. Replace the local SAP simulator with the approved ABAP/RAP service and Destination.
6. Connect centralized logging, monitoring, alerting and TLS termination.

## USB host detection update

Verified on 2026-12-16 with a removable Windows drive connected:

- Windows host query detected drive `E:` and returned capacity/free-space metadata without reading volume labels or file contents.
- Authenticated `getSecurityDashboard()` returned HTTP 200 with `usbDevice.status = CONNECTED` and `sourceAvailability.removableStorage = true`.
- USB device presence is shown separately from the security monitor's USB backup hash check. A connected drive is not reported as a verified backup.
- The helper tests cover connected, absent, unsupported-platform, malformed-response and invalid-drive cases.
- Ordered regression command `npm run test:regression`: PASS, including CAP compile, USB tests, replay/concurrency, simulator, policy, kill-switch, AI proposal, end-to-end workflow, frontend lint and production build.

Live host-device detection requires the CAP service to run directly on Windows. The Linux container cannot automatically see a host Windows USB volume; container deployments need an explicitly configured storage integration.

## BTP production preparation checks

- BTP configuration regression tests: 3 passed.
- Effective CAP production profile: XSUAA authentication and HANA database; development profile: mocked authentication and SQLite.
- `npm run build:btp`: PASS; React assets copied to the App Router and `cds build --production` completed.
- Generated App Router `index.html` and assets are present; local `.cdsrc-private.json` was not copied into CAP output.
- Backend and App Router production dependency audits: 0 vulnerabilities; frontend dependency installation during the BTP build reported 0 vulnerabilities.
- Full `npm run test:regression` after these changes: PASS, including USB detection/API tests, approval assignment, BTP configuration, concurrency/replay, simulator, kill switch, policy, AI proposal, integrated workflow, ESLint, Vite build and production CAP build.
- End-to-end role regression: unprivileged execution authorization, simulator execution, approval and receipt-consumption attempts each returned HTTP 403; authorized workflow and replay checks passed.
- Latest complete `npm run test:regression` after role-specific access, issuer assignment and action-result changes: PASS. The E2E suite verified assigned-issuer authorization, immutable assignments, owner-filtered queues, dashboard redaction, and HTTP 403 denials for unprivileged and misassigned issuer attempts.
- Dashboard L2 tracker now reports these locally verified E2E, security and SQLite integrity milestones as `PASS locally`; production gates remain explicitly deferred.
- No local security-monitor report or report producer is present. The API now returns `UNKNOWN` with zero checks when that source is absent, and the UI explicitly reports unavailability instead of a false failed control.
- MTA archive build/deployment: NOT VERIFIED. Windows Application Control blocked execution of the downloaded `mbt` binary; the Cloud Foundry CLI and target BTP tenant are unavailable here.
- Real SAP ABAP/RAP integration: NOT VERIFIED; the existing execution adapter remains the local simulator.
- `gen/db` contains historical `.bak` schema files from earlier project work; the MTA descriptor excludes root and nested `.bak` files, but archive exclusion remains unverified until `mbt build` can run.

## Real-data and isolated-regression update — 2026-12-17

- Removed prefilled transaction values and structured proposal examples from the Operations UI. New requests now require the operator to provide the transaction details.
- Local development, production-optimized builds, CAP connectivity, and SAP simulator execution are labeled separately; the UI no longer describes the local simulator as live SAP data or an undeployed build as SAP BTP production.
- Removed the default demo blocked-supplier identifier from the simulator. Blocked suppliers are applied only when explicitly configured.
- The full `npm run test:regression` command passed. Live CAP workflow tests ran on a temporary SQLite copy, a copied key registry, and a separate temporary simulator ledger. The temporary directory and CAP process were cleaned up afterward.
- The Administrator Operations page now loads active agents from the protected `Agents` API, refreshes the registry every 30 seconds, and uses status-aware agent selection for the kill switch. E2E verified Administrator access returns HTTP 200 and unprivileged registry access returns HTTP 403.
- The local application database and simulator ledger were preserved. Existing database records from earlier automated runs remain; their removal was not authorized, so the dashboard may still show those historical test records.
- Live SAP ABAP/RAP connectivity, a production identity provider, and a deployed production data source remain NOT VERIFIED. No sample records or simulated connection are evidence of a live SAP integration.
