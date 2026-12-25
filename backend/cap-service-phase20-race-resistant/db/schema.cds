
namespace controltower.db;

using { cuid, managed } from '@sap/cds/common';

// 1. AI Agent Registration
entity AgentRegistry : cuid, managed {
    agentName   : String(100);
    agentType   : String(40);
    owner       : String(120);
    status      : String(20);
    riskLevel   : String(20);
}

// 2. Permissions assigned to AI agents
entity AgentPermission : cuid, managed {
    agent       : Association to AgentRegistry;
    actionType  : String(60);
    maxAmount   : Decimal(15,2);
    currency    : String(3);
    scope       : String(120);
    validFrom   : Date;
    validTo     : Date;
    status      : String(20);
}

// 3. Business actions proposed by AI agents

entity ActionRequest : cuid, managed {
    requestedBy       : String(120);
    assignedExecutionIssuer : String(120);
    executionIssuerAssignedAt : Timestamp;
    agent             : Association to AgentRegistry;
    actionType        : String(60);
    payload           : LargeString;
    amount            : Decimal(15,2);
    currency          : String(3);
    status            : String(30);

    // Policy evaluation results
    evaluationDecision : String(30);
    evaluationReason   : String(500);
    evaluatedAt        : Timestamp;

    // Combined Control Decision Evidence
    controlDecision          : String(30);
    controlReason            : String(500);
    controlledAt             : Timestamp;
    controlTransactionHash   : String(64);
    controlRiskAssessment_ID : UUID;
}

entity RiskAssessment : cuid, managed {
    request        : Association to ActionRequest;
    riskScore      : Integer;
    riskLevel      : String(20);
    riskFactors    : LargeString;
    assessedAt     : Timestamp;
    transactionHash : String(64);
    riskContextHash : String(64);
}


entity ApprovalRequests {
    key ID             : UUID;

    request_ID         : UUID;

    requestedBy        : String(100);

    assignedApprover   : String(100);

    status             : String(20);

    comments           : LargeString;
    decidedBy          : String(120);

    requestedAt        : Timestamp;

    decidedAt          : Timestamp;

    decision           : String(20);

    // Transaction Integrity Shield
    approvedPayload    : LargeString;

    payloadHash        : String(64);
}

entity ExecutionAuthorizations : cuid, managed {
    request             : Association to ActionRequest;
    authorizationType   : String(20);
    status              : String(20);
    approvedPayload     : LargeString;
    payloadHash         : String(64);
    authorizedAt        : Timestamp;
    authorizationReason : String(500);
    receiptJTI          : String(36);
}

entity AutomaticAuthorizationClaims : cuid, managed {
    request : Association to ActionRequest;
    claimedAt : Timestamp;
    claimStatus : String(20);
}

// Agent emergency suspension evidence
entity AgentSuspension : cuid, managed {
    agent             : Association to AgentRegistry;
    status            : String(20);
    reason            : LargeString;
    suspendedAt       : Timestamp;
    suspendedBy       : String(120);
    reactivatedAt     : Timestamp;
    reactivatedBy     : String(120);
}

// Versioned organizational transaction policies
entity ControlPolicy : cuid, managed {
    agent               : Association to AgentRegistry;
    actionType          : String(60);
    policyVersion       : String(20);
    status              : String(20);
    effectiveFrom       : Date;
    effectiveTo         : Date;
    currency            : String(3);
    minimumAmount       : Decimal(15,2);
    maximumAmount       : Decimal(15,2);
    approvalAboveAmount : Decimal(15,2);
    allowFrom           : Decimal(15,2);
    allowTo             : Decimal(15,2);
    approvalFrom        : Decimal(15,2);
    approvalTo          : Decimal(15,2);
    denyFrom            : Decimal(15,2);
    denyTo              : Decimal(15,2);
    blocked             : Boolean default false;
    reason              : LargeString;
}

entity DemoAgentLimitSetup : cuid, managed {
    currency     : String(3);
    allowFrom    : Decimal(15,2);
    allowTo      : Decimal(15,2);
    approvalFrom : Decimal(15,2);
    approvalTo   : Decimal(15,2);
    denyFrom     : Decimal(15,2);
    denyTo       : Decimal(15,2);
    status       : String(20);
    agent        : Association to AgentRegistry;
}

entity PolicyEvaluation : cuid, managed {
    request       : Association to ActionRequest;
    policy        : Association to ControlPolicy;
    policyVersion : String(20);
    policySnapshot: LargeString;
    decision      : String(30);
    reason        : LargeString;
    transactionHash : String(64);
    evaluatedAt   : Timestamp;
}

// Receipt replay-protection ledger
@assert.unique: { uniqueJti: [jti] }
entity ReceiptConsumptions : cuid, managed {
    jti               : String(36) not null;
    request           : Association to ActionRequest;
    transactionHash   : String(64);
    consumedAt        : Timestamp;
    receiptExpiresAt  : Timestamp;
    consumptionStatus : String(20);
}

@assert.unique: { uniqueJti: [jti] }
entity AuthorizationReceiptInbox : cuid, managed {
    request          : Association to ActionRequest;
    jti              : String(36) not null;
    receipt          : LargeString;
    status           : String(20) not null;
    sourceIssuer     : String(120) not null;
    receivedAt       : Timestamp;
    expiresAt        : Timestamp not null;
    executionID      : String(36);
    consumedAt       : Timestamp;
    consumedBy       : String(120);
    failureReason    : String(500);
}

@assert.unique: { reminderKey: [reminderKey] }
entity AdminWorkflowReminder : cuid, managed {
    reminderKey : String(180) not null;
    request_ID  : UUID not null;
    workflow    : String(40) not null;
    reminderNumber : Integer not null;
    receivedAt  : Timestamp not null;
    expiresAt   : Timestamp not null;
    recipient   : String(120);
    title       : String(200) not null;
    message     : String(1000) not null;
    emailStatus : String(20) not null;
    emailError  : String(500);
}
