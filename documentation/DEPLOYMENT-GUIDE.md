# CONTROLTOWER AI Deployment Guide

## Local development target

Docker Desktop or a compatible Docker Engine on a workstation or controlled server.
Docker Compose forces the CAP development profile (mock users and SQLite). It is
not the production deployment target.

## Local role access

The local dashboard and CAP service enforce the same role boundaries:

- **Administrator:** system-wide management and data, including agent controls, security, keys, audit, alerts, and backups. Administrator alone cannot submit, approve, authorize, execute, or consume receipts.
- **Requester:** Overview and Operations; can submit and evaluate requests they own, and read only their own request records. Requesters cannot assign execution issuers.
- **Approval Manager:** Overview and Operations, with approvals limited to the assigned user or configured approval-role queue.
- **Execution Issuer:** Overview and Operations, with authorization records limited to records created by that issuer.
- **Receipt Consumer:** Overview and Operations, with receipt records limited to records created by that consumer.
- **Unprivileged:** personal Overview only; no request, approval, execution, receipt or system-wide data access.

Security Checks, Key Management, Audit Checkpoints, Backup & Recovery, and Alert
History are administrator-only. CAP authorization and record filters protect
the API as well as the navigation. Non-administrator dashboard responses omit
system-wide reports, keys, checkpoints, alerts and USB-device details. Local
Basic-authentication users are development fixtures; map equivalent roles to
approved identity-provider role collections before production use.

Requesters submit requests without an issuer assignment. CONTROLTOWER evaluates
each request, and the Administrator then assigns an ExecutionIssuer through the
management queue. An assigned request that requires approval appears in the
issuer's worklist as **Waiting for Approval Manager**; authorization becomes
available only after the Approval Manager approves it. Requests that do not
require approval appear as ready for issuer authorization. The assignment must
match the authenticated principal when that issuer authorizes or executes; both
manager-approved and automatic paths enforce it. Direct assignment changes
through the public Requests API are rejected. Administrator access is not an
operational-role override; assign Approval Manager, Execution Issuer, or
Receipt Consumer separately when those duties are intended.

On the Operations page, Requesters select an active agent from a limited
read-only catalog; Administrators select agents from the full live `Agents`
registry for management. Both lists refresh every 30 seconds and fail closed
when unavailable. The agent kill switch lists registry entries with their
current status and only enables the action appropriate to that status.
Requesters can read the agent catalog but only Administrators can create,
update, or delete agents or permissions through CAP.

Administrators can open **Agent Setup** to create a saved demo limit setup for
INR, USD, or AED, with one inclusive Allow range, one Approval-required range,
and one Deny range. The Deny range's upper bound may be left blank to cover all
higher values. Overlapping ranges are rejected; amounts not covered by any
range are denied. Select a saved setup in **Hosted demo agent** and provision it
to create an active simulator agent, matching permission, and agent-scoped
policy. Provisioning is idempotent. These agents only enable the simulator
workflow; they do not connect SAP or configure an AI provider. Setup creation,
listing, provisioning, and agent write operations require the Administrator
role at the CAP API.

For local development, configure a dedicated mock-auth user with the
`Requester` role in the private `.cdsrc-private.json`; do not add that role to
the unprivileged regression-test user. In BTP, assign the `Requester` XSUAA
role collection to the people who may submit requests.

After updating an existing local workspace, make a verified backup and run
`npm run migrate:execution-assignment` before starting CAP. The migration adds
the nullable SQLite column and refreshes the Requests projection view. Existing
requests are deliberately left unassigned; this avoids granting execution
rights implicitly. Non-administrator issuers cannot authorize or execute those
legacy requests.

## Administrator operations oversight and reminders

Administrators can open **Admin Operations** to review the last 30 days of
request outcomes, policy and risk evaluations, Approval Manager decisions,
Execution Issuer authorizations and simulator results, and Receipt Consumer
handoffs and consumptions. Expand a request to inspect its details; expand a
policy evaluation to see the policy terms captured when it was evaluated.
Administrators can open **View audit summary** for a consumed receipt and use
**Print / Save as PDF** in the browser dialog. The summary deliberately excludes
the signed JWT and is informational, not an authorization credential or a
cryptographically signed document.

The oversight view and its API are Administrator-only and read-only. Source
requests, decisions, and signed audit records are retained; only Administrator
reminder inbox entries are deleted 30 days after they are received. The
dashboard reports reminder email delivery status and does not expose receipt
tokens or JTIs.

When an approval, assigned issuer action, or receipt consumption remains
pending for 24 hours, CONTROLTOWER creates an in-app Administrator reminder and
repeats it daily until the workflow advances. An expired, unconsumed receipt is
identified as expired and may require issuer follow-up. The CAP service checks
for overdue work in the background and when the Administrator overview is
refreshed.

Email reminders are optional and use SMTP. Configure the following backend
environment variables through an approved secret store (or the ignored root
`.env` file for local Docker use):

- `CONTROLTOWER_ADMIN_EMAILS`: comma-separated Administrator email addresses.
- `CONTROLTOWER_SMTP_HOST` and `CONTROLTOWER_SMTP_PORT`.
- `CONTROLTOWER_SMTP_FROM`.
- `CONTROLTOWER_SMTP_USER` and `CONTROLTOWER_SMTP_PASSWORD` when the SMTP relay
  requires authentication.
- `CONTROLTOWER_SMTP_SECURE`: `true` for implicit TLS (typically port 465);
  otherwise STARTTLS is required.

Never commit SMTP credentials or paste them into chat. Without valid SMTP
configuration, in-app reminders still appear and the dashboard explains that
email delivery is not configured. For an existing local SQLite database, run
the idempotent migration before starting CAP:

```powershell
npm run migrate:admin-operations
```

Docker startup applies this migration automatically. Production database
deployment must apply the updated CAP model before the new service version is
started. Policy evaluations created before this change may not have a saved
policy-terms snapshot; their original evaluation decision and reason remain
visible.

## Security-monitor report data

The Security Checks page reads the newest
`reports/security-monitor/security-report-<timestamp>.json` file relative to the
CAP service working directory. Administrators can select **Run security tests**
to execute the isolated concurrency and receipt-replay regression checks. Their
actual results are persisted as a security report; the current alert state and
append-only alert history are derived from those same results. A failed test is
recorded as `ALERT`, not hidden or replaced with a healthy default. The checks
use temporary SQLite fixtures and do not modify operational databases. When no
run has occurred, the dashboard reports these sources as unavailable rather
than inventing results.

## Manual encrypted backups

The Backup & Recovery page supports manual encrypted backups only; no Windows
scheduled task is created. Configure these backend environment variables before
starting CAP:

- `CONTROLTOWER_BACKUP_LOCAL_DIR`: local archive directory.
- `CONTROLTOWER_BACKUP_USB_DIR`: removable-drive archive directory on a different
  drive from the local copy.
- `CONTROLTOWER_BACKUP_PASSWORD`: a unique password of at least 16 characters,
  supplied through an approved secret store. Never commit or paste this password.
- `CONTROLTOWER_BACKUP_RETENTION_DAYS`: archive retention from 1 to 3650 days.
- `CONTROLTOWER_BACKUP_REPORT_DIRECTORY`: optional report location; defaults to
  `reports/backup-recovery`.

Every manual backup is written to the local archive directory. A second copy is
written to the USB destination only when the Windows host monitor confirms that
drive `E:` is connected. In Docker, the backend hands the encrypted archive to
the Windows host monitor, which copies it to `E:\CONTROLTOWER-BACKUPS` and
confirms the destination SHA-256; it does not rely on a Docker bind mount of the
removable drive. If `E:` is absent or its connection cannot be verified, the
USB copy is skipped and reported as `SKIPPED`; the local backup still runs. If
`E:` is detected but writing or verification fails, the USB check is reported
as `FAIL` while the local copy is retained. USB retention deletes only expired
archives whose hashes match locally verified archives; other files are kept.

The archive contains consistent SQLite snapshots of the application and signing
key registry, the simulator ledger when present, security reports/alerts, and
audit-checkpoint JSON files. It excludes private authentication/configuration
files and credentials. Each destination copy is encrypted with AES-256-GCM and
uses a per-archive salt with scrypt to derive its key from the configured
password. Verification decrypts in memory and checks entry hashes. Retention
removes only old archives that authenticate with the current password;
unverified files and archives made with another password are preserved.

To recover an archive, use a terminal and choose a destination folder path that
does not already exist:

```powershell
npm run backup:recover -- "D:\SAP-Proj\ControlTower\Backups\<archive>.ctbak" "D:\Recovered-ControlTower"
```

The recovery command prompts for the password without echoing it, authenticates
the archive, and extracts verified entries without overwriting existing files.
The output contains the recovered snapshots; it does not replace a running
application's database or constitute a full deployment restore drill. Keep the
password in a protected password manager, separately from both backup drives.
If the password is lost, the archives cannot be recovered.

Administrators can select **Create and verify backups**. The requested local
folder is on the same D: drive as this workspace, so it is not protection from
loss of that drive; the E: removable-drive copy is the independent copy. Confirm
that the USB device is attached before each manual run.

## Free demo deployment (Vercel + Render + Neon + Auth0)

The repository includes a Vercel build/rewrite configuration and a Render
Blueprint for a hosted demo. This is not a production deployment: Render Free
services sleep when idle, Neon and Auth0 enforce changing free-plan quotas, and
provider free plans do not provide an uptime or recovery guarantee. Check the
current provider limits before relying on the service for important data. The
Render service named `controltower-api` is the target of the Vercel rewrite.
Its current public hostname is `controltower-api-mk4p.onrender.com`; if it
changes, update both Vercel config files and redeploy Vercel.

The hosted backend uses Auth0 Bearer tokens and Neon PostgreSQL. SQLite remains
the local development mode. Never expose the database URL, Auth0 Management API
client secret, or signing private keys in browser code, source control, or chat.
Configure secrets only in the provider dashboards.

### 1. Configure Auth0

1. Create a Single Page Application and an API with audience
   `https://controltower-api`.
2. Enable API RBAC and **Add Permissions in the Access Token**.
3. Add these exact API permissions and assign only the permissions each person
   needs: `controltower:administrator`, `controltower:requester`,
   `controltower:approval-manager`, `controltower:execution-issuer`, and
   `controltower:receipt-consumer`. Backend roles are derived from the verified
   token's `permissions` claim; generic role claims are not trusted.
4. Once Vercel assigns the deployment URL, add it to the SPA's Allowed Callback
   URLs, Allowed Logout URLs, and Allowed Web Origins. Add
   `http://localhost:5173` for local frontend development if needed.
5. Record the Auth0 tenant domain, SPA client ID, and API audience for the
   provider environment variables below.
6. Create a Machine-to-Machine application authorized for the Auth0 Management
   API. Grant only `read:roles`, `read:users`, and `read:role_members`.
   Assign the `controltower:execution-issuer`
   permission for the `https://controltower-api` API to the Auth0 roles used by
   execution issuers. The Administrator dropdown lists members of roles that
   grant that exact API permission, and CAP rechecks the selected identity
   against Auth0 before saving an assignment. The directory uses direct role
   assignments; Auth0 group-based role membership is not included.
7. Set `AUTH0_MANAGEMENT_CLIENT_ID` and
   `AUTH0_MANAGEMENT_CLIENT_SECRET` as backend-only secrets on Render. These
   credentials are used only by CAP; never add them to Vercel or `VITE_*`
   variables. In local development, the dropdown uses configured mocked users
   with the `ExecutionIssuer` role.

### 2. Create and configure Neon

Create a Neon PostgreSQL project and database, copy its TLS-required connection
string, and set it as Render's `DATABASE_URL`. Do not commit the URL. The
Render startup applies the CAP schema and creates the PostgreSQL sidecar tables.
Set `NEON_API_KEY` and `NEON_PROJECT_ID` in the Render backend environment so
the application can query Neon project settings using the read-only
`GET /projects/{project_id}` API. The Security Overview counts Neon recovery as
available only when the API confirms a positive `history_retention_seconds`
window. The Backup & Recovery page shows the current history window and states
that this check does not perform a restore drill. Keep the API key in Render's
secret environment, never in Vercel, source control, or chat.

Neon's history window enables point-in-time recovery within the configured
retention period. Confirm its duration and cost in Neon, and perform a restore
drill separately in a non-production branch before claiming recovery testing
is complete. The dashboard check verifies provider access and configuration,
not the successful completion of a restore.

### 3. Provision signing keys

Provide one RSA receipt-signing key pair and a separate RSA audit-checkpoint
key pair. Each pair must match. Set the PEM bytes as Base64 values in Render's
environment variables:

- `CONTROLTOWER_RECEIPT_PRIVATE_KEY_B64`
- `CONTROLTOWER_RECEIPT_PUBLIC_KEY_B64`
- `CONTROLTOWER_AUDIT_CHECKPOINT_PRIVATE_KEY_B64`
- `CONTROLTOWER_AUDIT_CHECKPOINT_PUBLIC_KEY_B64`

Keep both private keys in a protected password manager or secret manager and
rotate them by updating Render secrets and redeploying. Hosted key activation
and revocation are deliberately not exposed through the local key-management
UI. Never place private PEM files in the repository.

### 4. Deploy the Render API

1. Connect the repository to Render and create a Blueprint from `render.yaml`.
2. Set `DATABASE_URL`, `NEON_API_KEY`, `NEON_PROJECT_ID`, `AUTH0_DOMAIN`,
   `AUTH0_AUDIENCE`, `AUTH0_MANAGEMENT_CLIENT_ID`,
   `AUTH0_MANAGEMENT_CLIENT_SECRET`, and the four signing key variables on the
   `controltower-api` service.
3. Deploy and wait for the Render health check at `/health`.
4. Confirm the service logs show successful CAP database deployment, sidecar
   migration, and startup. A sleeping free service may take time to wake.

The free Render service and Neon database are separate providers; the Blueprint
does not create or link a database automatically.

### 5. Deploy the Vercel dashboard

1. Import the `frontend/react-dashboard` project as a **single project** in
   Vercel, with `frontend/react-dashboard` as its root directory and Vite as
   its framework preset. Its local `vercel.json` proxies `/odata/*` to Render.
2. Add these Vercel **build** environment variables:
   `VITE_AUTH0_DOMAIN`, `VITE_AUTH0_CLIENT_ID`, and `VITE_AUTH0_AUDIENCE`.
3. Deploy, then add the resulting Vercel domain to the Auth0 SPA allowlists and
   redeploy if the build-time values or domain changed.
4. Sign in with each assigned role and verify that forbidden operations are
   denied by the API, not merely hidden by the dashboard.

The Vercel rewrites currently target
`https://controltower-api-mk4p.onrender.com`. Change the destination in both
`vercel.json` files if Render assigns a different service hostname.

### Hosted-mode boundaries and verification

Hosted simulator replay protection, audit checkpoint chains, security-monitor
reports, alert state, and alert history use PostgreSQL. The simulator still
does not call an SAP system: real ABAP/RAP connectivity and contracts remain
unverified. Render runs Linux and cannot directly access a Windows user's
Downloads folder or USB drive. Hosted manual export therefore snapshots the
current PostgreSQL schema in a repeatable-read transaction, creates a
standard AES-256 password-protected ZIP using the configured
`CONTROLTOWER_BACKUP_PASSWORD`, and transfers only the ZIP from the
Administrator's browser to that user's local companion. The export is limited
to 25 MB of database/snapshot data and a 50 MB encrypted archive to bound
hosted-service and browser memory use. It excludes Render environment
variables and credentials. Neon
point-in-time recovery remains the database restore mechanism; the exported
archive is an additional encrypted snapshot, not an automatic database restore.

Set `CONTROLTOWER_BACKUP_PASSWORD` as a private Render environment variable
before enabling hosted exports. Use at least 16 characters, store it in a
password manager separate from both backup copies, and never commit or paste it.
If it is missing, the hosted export action remains unavailable.

To display USB presence from the Administrator's own PC while using the hosted
dashboard, use the optional Windows companion locally. To install it
to start automatically at Windows sign-in, run this once from the backend
folder while signed in as the Windows user who will use the dashboard. Each
Windows account should install its own task; its backup copy goes to that
account's Downloads folder.

```powershell
Set-Location backend\cap-service-phase20-race-resistant
npm run usb:companion:install
```

Rerun this command after updating the repository so the running companion is
restarted with the current source.

The installer allows only `https://control-tower-ai-h14.vercel.app` by default.
For another dashboard origin, pass its exact HTTPS origin:

```powershell
npm run usb:companion:install -- -DashboardOrigin "https://dashboard.example"
```

For manual startup instead, set
`CONTROLTOWER_USB_COMPANION_ALLOWED_ORIGINS` to the exact HTTPS origin and run
`npm run usb:companion`. Never use wildcards or include a path in the origin.
The companion binds only to `127.0.0.1:4317` and accepts requests only from that
configured dashboard origin. It reports drive letter and capacity locally; USB
status is not uploaded to the CAP API. For Administrator-triggered hosted
exports, it accepts only a bounded encrypted archive with a strict ControlTower
filename and matching SHA-256, then writes verified copies to the current
Windows user's actual Downloads folder under `Control Tower Backups` and to the
selected removable drive under the same folder. Hosted exports are standard
AES-256 encrypted ZIP files. The archive contains a JSON manifest and readable
JSONL table snapshots; the files are not individually encrypted, so extract
them only into a trusted folder. Windows Explorer cannot open AES-encrypted
ZIPs; use 7-Zip and the configured `CONTROLTOWER_BACKUP_PASSWORD`. Without a
connected USB drive, the button remains enabled and creates the Downloads copy;
the USB result is reported as skipped. If multiple USB drives are connected,
select a drive first; the button stays disabled until one is selected. It cannot
write arbitrary paths or overwrite existing archive files. The saved result
separately reports Downloads and USB verification, including partial failure.
The installed task runs as the current Windows user; allow the browser's local
network prompt if shown. Keep the companion running for the entire transfer.

Administrators can use **View an encrypted backup** on the Backup & Recovery
page to select a `.zip` file and enter its password. The browser sends the
archive and password only to the loopback companion; it verifies/decrypts the
archive locally and returns bounded text previews. Preview is limited to 50 MB
and does not expose complete binary/SQLite contents. Legacy `.ctbak` files
remain previewable and recoverable using `npm run backup:recover`.

Before calling the hosted demo verified, run the backend and frontend tests,
deploy the services, then exercise login, each role boundary, policy and
approval flows, simulator replay rejection, audit-chain verification, and
database restore. Keep screenshots/logs without tokens or secret values as
evidence. The repository configuration alone does not mean either provider has
been deployed or that end-to-end hosting has passed.

## Build and deploy

1. Install Node.js 24+ and Docker with Compose.
2. From the workspace root, run `docker compose up --build -d`.
3. Wait for the backend health check to pass.
4. Open `http://localhost:8080`.
5. Confirm the dashboard loads and CAP metadata is reachable through `/odata/v4/control-tower/$metadata`.

## Verification

Run:

- `npm run test:security`
- `npm run test:execution-assignment`
- `npm run test:frontend`
- `npm run compile`
- `npm run build`
- `npm run test:regression` (starts a CAP service against temporary SQLite copies)
- `docker compose ps`
- `docker compose logs --tail=100 backend`
- `docker compose logs --tail=100 frontend`

The regression runner isolates live API tests from the operational SQLite files.
It snapshots the current application database and key registry into a temporary
directory, uses a separate simulator ledger, and removes those temporary files
after the run. Individual live API tests require `CONTROLTOWER_API_URL` to be
set explicitly; do not point it at the operational application service. The
regression runner also directs security-monitor reports and alert history to
its temporary directory instead of the operational report folder.

## Recovery

1. Stop deployment: `docker compose down`.
2. Restore the SQLite database from a verified backup.
3. Rebuild: `docker compose up --build -d`.
4. Repeat security tests and dashboard acceptance checks.

## SAP BTP production preparation

The CAP production profile is configured for XSUAA and HANA. The MTA descriptor
defines the CAP service, App Router, XSUAA role templates/collections and HANA
HDI container. The App Router protects API and static UI routes; API writes use
CSRF protection. The production UI uses the IAS-backed XSUAA session and the
backend's assigned roles. Local Basic authentication and SQLite are limited to
development.

From the workspace root, prepare the production React assets and CAP build:

```powershell
npm run build:btp
```

To package and deploy, an SAP BTP Cloud Foundry target, `mbt`, the Cloud Foundry
CLI and its MultiApps plugin are required. Run the package/deploy commands from
the backend directory:

```powershell
mbt build
cf login
cf deploy mta_archives/cap-service_1.0.0.mtar
```

The actual IAS trust, role-collection assignment, HANA provisioning, MTA archive
build/deployment and target-environment acceptance must be completed and
verified in the selected BTP tenant. This workspace has not been deployed to a
tenant.

## Production exit criteria

- IAS trust and XSUAA role collections are configured and assigned to users.
- HANA is provisioned and recovery/backup procedures are tested.
- Private signing keys and credentials are provisioned through approved managed services.
- TLS terminates at an approved reverse proxy or load balancer.
- Central logs and metrics are connected to the operations platform.
- The simulator is replaced by the approved SAP ABAP Cloud/RAP service and Destination.
- Administrator-only agent suspension and reactivation are mapped to the production IAM role model.
- MTA packaging, deployment, smoke tests and failure-recovery tests pass in the target tenant.

## SAP AI Core proposal generation

The Requester proposal workflow sends the entered description to SAP AI Core only after the user confirms the transfer and selects **Generate draft with SAP AI Core**. The backend requires a configured orchestration model and a server-side AI Core binding: set `AICORE_MODEL_NAME` and provide `AICORE_SERVICE_KEY` for local use, or bind the AI Core service so the deployment receives `VCAP_SERVICES`. Set `AICORE_RESOURCE_GROUP` when the deployment uses a non-default resource group. Keep service keys out of source control and frontend configuration.

For local Docker, copy the root `.env.example` to `.env` and set the model name and service key there; set the resource group only when needed. Docker Compose passes these values to the backend container only. Rebuild/restart the stack after changing them. Do not put AI Core credentials in `.cdsrc-private.json` or frontend variables.

The orchestration response is constrained to a JSON schema and validated again by the backend. The backend supplies the authenticated requester, active registered agent, request UUID, `proposed_by`, and `execution_authorized: false`; model output cannot set approval or execution authority. Generation creates no database record. The user must review and submit the draft; the submitted request then receives policy, risk, and control evaluations. Approval and execution remain separate workflows.

If the binding or model is unavailable, the generation action returns an explicit configuration/provider error and does not fall back to sample data. The SAP AI Core provider has not been live-verified until a valid service binding and active orchestration model deployment are configured and tested in the target environment.

## Local SAP-compatible simulator

`POST /odata/v4/control-tower/executeAtSAP` accepts `{ "requestID": "<UUID>", "receipt": "<signed JWT>" }` and requires the `ExecutionIssuer` role. CAP verifies that the current request, stored authorization and required approval match the signed claims. The adapter independently checks the signature and transaction hash, applies simulator business checks, then uses the local SQLite ledger or hosted PostgreSQL ledger with unique constraints to reject receipt replay and duplicate transaction fingerprints.

This adapter is a controlled test simulator, not ABAP/RAP or a production SAP connection; neither ledger performs a real SAP call. It supports `PURCHASE`, defaults to a maximum amount of 100000, and has no default blocked-supplier entries. The default INR purchase policy allows amounts up to and including INR 50000, requires approval above INR 50000 through INR 100000, and denies amounts above INR 100000. Permission, risk, and other controls may apply stricter outcomes. Configure `SAP_SIMULATOR_MAX_AMOUNT` and `SAP_SIMULATOR_BLOCKED_SUPPLIERS` for isolated test cases.

Run `npm run test:sap-simulator` for unit tests and `npm run test:e2e` for the integrated approval-to-simulator workflow.
