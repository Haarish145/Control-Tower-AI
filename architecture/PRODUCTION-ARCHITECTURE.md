# CONTROLTOWER AI Architecture

## Production target (SAP BTP Cloud Foundry)

```mermaid
flowchart LR
    User[User browser]
    UI[React dashboard]
    Router[BTP App Router<br/>XSUAA session and CSRF]
    CAP[CAP service<br/>role checks and workflow]
    Auth[XSUAA<br/>IAS trust and role collections]
    HANA[(HANA Cloud<br/>HDI container)]
    SAP[Approved ABAP Cloud / RAP service<br/>not yet connected]

    User --> UI
    UI --> Router
    Router <--> Auth
    Router --> CAP
    CAP <--> HANA
    CAP -. Future Destination integration .-> SAP
```

The UI is served through the App Router. The router protects API and static
content with XSUAA; write requests use CSRF protection. CAP enforces the
requester's identity and authorization roles for approval, execution and
receipt operations. The BTP account must establish IAS trust and assign the
XSUAA role collections before production use.

The CAP service is currently configured with HANA for production, but the
workflow still uses the local SAP-compatible simulator. The dotted SAP
connection is a deployment dependency, not an implemented or verified
integration.

## Local development

```mermaid
flowchart LR
    Browser[Browser]
    Vite[Vite development server]
    CAP[CAP service<br/>mock authentication]
    SQLite[(SQLite)]
    Simulator[Local SAP-compatible simulator]

    Browser --> Vite
    Vite --> CAP
    CAP <--> SQLite
    CAP --> Simulator
```

Docker Compose explicitly selects the development profile. It is for local
validation and does not provide production IAS/XSUAA, HANA or an SAP system.
Windows USB presence detection is available when CAP runs directly on Windows;
containerized deployments require a separate host-device integration.
