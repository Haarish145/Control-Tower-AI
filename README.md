# CONTROLTOWER AI

CONTROLTOWER AI is a CAP-based authorization and controlled execution service with a React security operations dashboard.

## Canonical workspace

The maintained implementation is:

- Backend: `backend/cap-service-phase20-race-resistant`
- Frontend: `frontend/react-dashboard`

Historical milestone directories are not runtime dependencies.
See the [production architecture](architecture/PRODUCTION-ARCHITECTURE.md),
[deployment guide](documentation/DEPLOYMENT-GUIDE.md), and
[acceptance evidence](documentation/FINAL-ACCEPTANCE-EVIDENCE.md).

## Verified baseline

- Frontend: Vite/React production build
- Backend: SAP CAP model compilation
- Replay protection: isolated duplicate-JTI rejection
- Concurrent execution: exactly one isolated receipt consumption succeeds
- Local CAP-to-SAP-simulator E2E: approval, execution, receipt and replay verified
- Agent kill switch: suspend/reactivate verified with request blocking and audit evidence
- Versioned policy engine: `POLICY-V1`, INR amount and approval thresholds verified
- Structured AI proposal integration: schema validation, duplicate protection and prompt-injection rejection verified
- Docker Compose configuration: validated; actual container startup still needs Docker Engine
- Production CAP profile: XSUAA and HANA resolve without local credentials; development remains mocked auth and SQLite
- BTP preparation: App Router, XSUAA roles, HANA MTA configuration and production React/CAP build are present; tenant deployment is not yet verified

## Run locally

From the workspace root, install locked dependencies:

```powershell
npm run install:all
```

In separate terminals, start backend and frontend:

```powershell
npm run start:backend
npm run start:frontend
```

For encrypted backups, set the backup environment variables in the backend
terminal before running `npm run start:backend`; the backend inherits that
terminal's environment.

Open `http://localhost:5173` and sign in with a locally configured user.

## Request and role workflow

- **Requester:** submits an action request and runs policy, risk, and combined-control evaluation. Requesters can read only their own requests and cannot assign an issuer.
- **Administrator:** handles system management and assigns an Execution Issuer to an evaluated request. Administrator alone does not grant permission to submit, approve, authorize, execute, or consume receipts.
- **Approval Manager:** reviews requests that require human approval.
- **Execution Issuer:** authorizes and executes only requests assigned to that user.
- **Receipt Consumer:** consumes the signed receipt after simulator execution.

For local development, assign the `Requester` role to a dedicated mock-auth user
in the private `.cdsrc-private.json` configuration. Keep the unprivileged test
user role-free. In production, assign users the corresponding XSUAA role
collections.

## Run containers

This Compose setup runs the app in **Local Development** mode: CAP uses
development authentication and SQLite, and transaction execution uses the SAP
simulator. It does not connect to a real SAP system. The application database
is stored separately from the Windows-host development database. The container
database, operational registry, simulator ledger, reports, and checkpoints
persist in a Docker volume across container restarts.
The optimized Docker frontend is explicitly marked as local mode so Basic-auth
sign-in and sign-out work without the production App Router `/logout` endpoint.
Compose explicitly enables a local simulator demo agent for the Operations page.
On backend startup it reconciles the simulator's INR purchase permission and
policy to a maximum of INR 100000, with approval required above INR 50000; this
is simulator-only and is not enabled in production. SAP AI Core proposal
generation remains unavailable until an active model deployment and server-side
service binding are configured.
When combined controls require approval, the request is assigned to the
Approval Manager role queue by default, so any signed-in user with that role
can review it. Set `CONTROLTOWER_APPROVER_ASSIGNMENT` to pin requests to one
approver. On local development startup, existing pending approvals assigned to
the previous demo user are moved into the role queue. A Requester receives the
evaluation results and any approval assignment after submission. The Operations
page refreshes the manager's pending queue every 10 seconds and shows an in-app
notice for newly received approvals. After evaluation, an Administrator assigns
an Execution Issuer from the management queue.
Execution Issuers also get a separate 10-second queue of manager-approved
requests and policy-allowed requests assigned to their authenticated user ID.
INR 50,000 is allowed without a manager approval; after policy, risk, and
combined-control evaluation, it goes directly to the assigned issuer. Selecting
that item fills the Request ID without an Approval ID, and the issuer uses
**Authorize request** before **Execute at SAP simulator**. Requests requiring
approval continue through the Approval Manager before reaching the issuer.

The backend mounts the project-local `Backups` folder. In Docker, the Windows
host monitor copies a verified archive to `E:\CONTROLTOWER-BACKUPS` through a
request/confirmation queue; it does not rely on a removable-drive bind mount.
Use `npm run start:docker` to start the Windows USB monitor in the background
and then build/start Compose. The command securely prompts for the
backup password if it is not already set in the PowerShell environment. Keep
the configured E: path available when starting or recreating Docker.

The host monitor polls Windows removable drives every five seconds and publishes
a small report to an ignored local runtime folder, which the backend mounts
read-only. The report expires after 30 seconds, so stopping the monitor makes
the USB source unavailable instead of preserving a stale connected status.
Once the backend is healthy, ejecting the USB updates the dashboard to **No
removable drive detected** on the next status refresh. A running Docker
container may keep its E: bind mount visible after ejection; the application
uses the Windows host report for physical device status, not that mount.
`docker compose up` alone does not start the Windows monitor; use the npm
wrapper. Stop both the monitor and containers with `npm run stop:docker`.
In Docker, run **Security Checks → Run security tests** as an Administrator to
generate the security report and alert state. Successful simulator execution
and receipt-consumption events each create an RSA-signed audit checkpoint. The
dashboard verifies each signature and the sequence/hash chain using the
provisioned audit public key. Checkpoints contain event type, request ID,
transaction hash, status and timestamp; receipt tokens and purchase payloads
are excluded. With the host monitor running, all five monitoring sources can
report their state even when no USB drive is connected; source availability
does not mean the device itself is present.
Checkpoint writes use an exclusive lock to prevent concurrent sequence
allocation. If an abrupt shutdown leaves the lock behind, writes fail closed;
confirm that no backend writer is running before removing a stale lock.
Unsigned legacy checkpoints are displayed as **UNKNOWN** and are not extended
automatically, because their signatures and chain cannot be verified locally.

To enable password-protected backups, enter the password securely in the same
PowerShell window used for Compose. The password is not saved in the project:

```powershell
$secure = Read-Host 'Enter your backup password' -AsSecureString
$env:CONTROLTOWER_BACKUP_PASSWORD = [System.Net.NetworkCredential]::new('', $secure).Password
Remove-Variable secure
```

Use the same password when recreating the containers or recovering archives.
Without it, the application still runs locally, but backup creation remains
disabled. Anyone with administrative access to the local Docker engine can
inspect container configuration; use this local-development setup only on a
trusted machine.

The wrapper starts and builds the containers:

```powershell
npm run start:docker
```

Open `http://localhost:8080`.

Check container health with `docker compose ps` and backend/frontend logs with
`docker compose logs backend frontend`.

Stop the monitor and containers without deleting persistent volumes:

```powershell
npm run stop:docker
```

## Tests

Run the ordered regression suite after local changes:

```powershell
npm run test:regression
```

The suite runs shared-database integration tests sequentially to avoid state
interference. It includes host USB-detection tests, BTP profile/configuration
checks, frontend lint/build, and a production `cds build`. Start the CAP backend
in a separate terminal first with `npm run start:backend`; the suite uses its
authenticated local API and configured local test accounts.

```powershell
npm run compile
npm run test:security
npm run test:receipt-inbox-migration
npm run test:sap-simulator
npm run test:policy-amounts
npm run test:policy
npm run test:e2e
```

```powershell
npm run build
```

## External USB status

When the CAP backend runs directly on Windows, the dashboard checks Windows
removable logical drives and refreshes the result with the security dashboard.
It reports only drive letters and capacity, not volume labels or file contents.
The detection is independent of USB backup verification: a connected drive does
not prove that an archive exists, matches, or can be restored. Inside Linux
containers, live detection is relayed from the Windows host by
`npm run usb:monitor`. Keep that monitor running; a missing or stale report is
shown as unavailable. The container's bind mount may remain visible after the
host USB device is ejected, so it is not used as a substitute for host detection.

## Local SAP-compatible execution simulator

The CAP service exposes `executeAtSAP` for users with the `ExecutionIssuer` role. It verifies the signed receipt, current request fingerprint, persisted authorization and (for manager-approved actions) approval evidence before calling the local simulator. The simulator validates supported action type, amount, currency and an optional blocked-supplier list, then atomically records one execution per receipt and transaction fingerprint.

The simulator is **not an SAP ABAP system and does not create SAP business documents**. It is the controlled local stand-in used until an ABAP Cloud/RAP endpoint and credentials are available.

- After a successful simulated execution, the signed receipt is handed to the Receipt Consumer inbox. The inbox and bearer token are available only to the Receipt Consumer role. Receipts expire after 120 seconds. Selecting a pending inbox item fills the existing receipt field, and successful consumption removes the stored token from the pending inbox. Expired and failed receipts are not consumable, and manual receipt entry remains available.
- Docker Compose applies an idempotent SQLite inbox migration before starting the CAP service, so an existing database volume receives the inbox table and service projection without replacing its existing records.
- INR PURCHASE policy: amounts up to and including INR 50000 are allowed without approval; amounts above INR 50000 through INR 100000 require Approval Manager approval; amounts above INR 100000 are denied. Permission, risk, and other controls may still deny or require approval.
- Default maximum transaction amount: `100000`
- Optional overrides: `SAP_SIMULATOR_MAX_AMOUNT`, `SAP_SIMULATOR_BLOCKED_SUPPLIERS`
- Default blocked demo supplier: `SUPPLIER_BLOCKED_DEMO`
- Run simulator checks: `npm run test:sap-simulator`
- Run CAP-to-simulator workflow: `npm run test:e2e`

## Configuration and secrets

No application password or private key is allowed in source code, the frontend bundle, or container image. Browser credentials remain in memory only for the current page session. Local basic-auth users are configured in the ignored `.cdsrc-private.json`; Compose explicitly runs the development profile with SQLite. The production CAP profile uses XSUAA and HANA, with IAS trust and role-collection assignment configured in the SAP BTP tenant. Signing keys and service credentials must be provisioned through approved managed services. Production deployment and real SAP ABAP/RAP connectivity remain external acceptance gates; see [DEPLOYMENT-GUIDE.md](documentation/DEPLOYMENT-GUIDE.md).
#   C o n t r o l - T o w e r - A I  
 #   C o n t r o l - T o w e r - A I  
 