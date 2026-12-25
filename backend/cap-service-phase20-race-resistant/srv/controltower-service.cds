
using { controltower.db as db } from '../db/schema';
using { cuid, managed } from '@sap/cds/common';

type EvaluationResult : {
    decision     : String(30);
    reason       : String(500);
    permissionID : UUID;
};

type IntegrityResult : {
    valid       : Boolean;
    reason      : String(500);
    expectedHash: String(64);
    actualHash  : String(64);
};

type RiskResult : {
    riskScore   : Integer;
    riskLevel   : String(20);
    riskFactors : String(2000);
};
type ControlDecisionResult : {
    decision  : String(30);
    reason    : String(500);
    riskScore : Integer;
    riskLevel : String(20);
    approvalID : UUID;
    assignedApprover : String(100);
};
type ApprovalReviewResult : {
    approvalID              : UUID;
    requestID               : UUID;
    approvalStatus          : String(20);
    requestedBy             : String(120);
    assignedExecutionIssuer : String(120);
    agentName               : String(100);
    actionType              : String(60);
    amount                  : Decimal(15,2);
    currency                : String(3);
    purpose                 : LargeString;
    policyDecision          : String(30);
    policyReason            : String(500);
    controlDecision         : String(30);
    controlReason           : String(500);
    riskScore               : Integer;
    riskLevel               : String(20);
    riskFactors             : LargeString;
};

type ExecutionResult : {
    allowed             : Boolean;
    status              : String(30);
    reason              : String(500);
    expectedHash        : String(64);
    actualHash          : String(64);
    authorizationID     : UUID;
    authorizationType   : String(20);
    receipt             : LargeString;
    receiptJTI          : String(36);
    receiptExpiresAt    : Timestamp;
};

type ReceiptConsumptionResult : {
    consumed             : Boolean;
    status               : String(30);
    reason               : String(500);
    requestID            : UUID;
    transactionHash      : String(64);
    jti                  : String(36);
    auditCheckpointID    : UUID;
    auditSequenceNumber  : Integer;
};

type SAPExecutionResult : {
    accepted             : Boolean;
    status               : String(40);
    reason               : String(500);
    requestID            : UUID;
    executionID          : UUID;
    transactionHash      : String(64);
    actionType            : String(60);
    jti                  : String(36);
    auditCheckpointID    : UUID;
    auditSequenceNumber  : Integer;
};

type AgentSuspensionResult : {
    agentID       : UUID;
    status        : String(20);
    reason        : LargeString;
    suspendedAt   : Timestamp;
};

type AIProposalResult : {
    accepted    : Boolean;
    requestID   : UUID;
    agentID     : UUID;
    actionType  : String(60);
    reason      : LargeString;
};

type AIProposalDraftResult : {
    generated : Boolean;
    proposal  : LargeString;
    reason    : LargeString;
};

type AIProposalProviderStatus : {
    configured            : Boolean;
    modelConfigured       : Boolean;
    serviceBindingConfigured : Boolean;
    reason                : LargeString;
};

type SecurityMonitorResult : {
    generatedAt   : Timestamp;
    overallStatus : String(20);
    passed        : Integer;
    failed        : Integer;
    total         : Integer;
    reportFilename: String(200);
};

type BackupOperationResult : {
    generatedAt   : Timestamp;
    overallStatus : String(20);
    localArchive  : String(200);
    usbArchive    : String(200);
    checks        : LargeString;
};

type HostedBackupExportResult : {
    generatedAt   : Timestamp;
    filename      : String(200);
    sha256        : String(64);
    sizeBytes     : Integer64;
    archiveBase64 : LargeString;
};

type ExecutionIssuerAssignmentResult : {
    requestID               : UUID;
    assignedExecutionIssuer : String(120);
    status                  : String(20);
};

service ControlTowerService {

    @cds.redirection.target
    @restrict: [
        { grant: 'READ', to: ['Administrator', 'Requester'] },
        { grant: ['CREATE', 'UPDATE', 'DELETE'], to: 'Administrator' }
    ]
    entity Agents as projection on db.AgentRegistry;

    @requires: 'Administrator'
    entity Permissions as projection on db.AgentPermission;

    @requires: 'Administrator'
    @readonly
    entity DemoAgentSetups as projection on db.DemoAgentLimitSetup;

    type DemoAgentProvisioningResult : {
        agentID            : UUID;
        agentName          : String(100);
        status             : String(20);
        actionType         : String(60);
        currency           : String(3);
        maximumAmount      : Decimal(15,2);
        approvalAboveAmount: Decimal(15,2);
        policyVersion      : String(20);
        alreadyProvisioned : Boolean;
        policyCreated      : Boolean;
    };

    type DemoAgentLimitSetupResult : {
        setupID      : UUID;
        agentID      : UUID;
        agentName    : String(100);
        currency     : String(3);
        allowFrom    : Decimal(15,2);
        allowTo      : Decimal(15,2);
        approvalFrom : Decimal(15,2);
        approvalTo   : Decimal(15,2);
        denyFrom     : Decimal(15,2);
        denyTo       : Decimal(15,2);
        status       : String(20);
        alreadyProvisioned : Boolean;
    };

    @requires: 'Administrator'
    action provisionDemoAgent() returns DemoAgentProvisioningResult;

    @requires: 'Administrator'
    action createDemoAgentLimitSetup(
        currency     : String(3),
        allowFrom    : Decimal(15,2),
        allowTo      : Decimal(15,2),
        approvalFrom : Decimal(15,2),
        approvalTo   : Decimal(15,2),
        denyFrom     : Decimal(15,2),
        denyTo       : Decimal(15,2)
    ) returns DemoAgentLimitSetupResult;

    @requires: 'Administrator'
    action provisionDemoAgentLimitSetup(
        setupID : UUID
    ) returns DemoAgentLimitSetupResult;

    @requires: ['Administrator', 'Requester']
    entity Requests as projection on db.ActionRequest;

    @requires: ['Administrator', 'ApprovalManager']
    @readonly
    entity ApprovalRequests as projection on db.ApprovalRequests;

    @requires: ['Administrator', 'ExecutionIssuer']
    @readonly
    entity ExecutionAuthorizations as projection on db.ExecutionAuthorizations;

    @requires: 'Administrator'
    @readonly
    entity AutomaticAuthorizationClaims as projection on db.AutomaticAuthorizationClaims;

    @requires: 'Administrator'
    entity RiskAssessments as projection on db.RiskAssessment;

    @requires: ['Administrator', 'ReceiptConsumer']
    @readonly
    entity ReceiptConsumptions as projection on db.ReceiptConsumptions;

    @requires: 'ReceiptConsumer'
    @readonly
    entity AuthorizationReceiptInbox as projection on db.AuthorizationReceiptInbox;

    @requires: 'Administrator'
    @readonly
    entity AgentSuspensions : cuid, managed {
        agent_ID       : UUID;
        status         : String(20);
        reason         : LargeString;
        suspendedAt    : Timestamp;
        suspendedBy    : String(120);
        reactivatedAt  : Timestamp;
        reactivatedBy  : String(120);
    }

    @requires: 'Administrator'
    @readonly
    entity ControlPolicies as projection on db.ControlPolicy;

    @requires: 'Administrator'
    @readonly
    entity PolicyEvaluations as projection on db.PolicyEvaluation;

    @requires: 'Requester'
    action evaluateRequest(requestID : UUID)
        returns EvaluationResult;

    @requires: 'Requester'
    action evaluateRisk(requestID : UUID)
        returns RiskResult;

    @requires: 'ReceiptConsumer'
    action consumeAuthorizationReceipt(
        receipt : LargeString
    ) returns ReceiptConsumptionResult;

    @requires: 'ReceiptConsumer'
    action getReceiptConsumerQueue()
        returns LargeString;

    @requires: 'Requester'
    action evaluateControl(requestID : UUID)
        returns ControlDecisionResult;

    @requires: 'Administrator'
    action assignExecutionIssuer(
        requestID : UUID,
        issuerID  : String(120)
    ) returns ExecutionIssuerAssignmentResult;

    @requires: 'Administrator'
    action getExecutionIssuerCandidates() returns LargeString;

    @requires: ['Administrator', 'ApprovalManager']
    action getApprovalReview(approvalID : UUID)
        returns ApprovalReviewResult;

    @requires: 'ExecutionIssuer'
    action getExecutionIssuerQueue()
        returns LargeString;

    @requires: 'ApprovalManager'
    action approveApproval(
        approvalID: UUID,
        approverID: String,
        comments: LargeString
    ) returns ApprovalRequests;

    @requires: ['Administrator', 'ApprovalManager']
    action verifyTransactionIntegrity(
        approvalID: UUID
    ) returns IntegrityResult;

    @requires: 'ExecutionIssuer'
    action authorizeExecution(
        approvalID : UUID
    ) returns ExecutionResult;

    @requires: 'ExecutionIssuer'
    action executeAtSAP(
        requestID : UUID,
        receipt   : LargeString
    ) returns SAPExecutionResult;

    @requires: 'ExecutionIssuer'
    action authorizeRequestExecution(
        requestID : UUID
    ) returns ExecutionResult;

    @requires: 'ApprovalManager'
    action rejectApproval(
        approvalID: UUID,
        approverID: String,
        comments: LargeString
    ) returns ApprovalRequests;

    @requires: 'Administrator'
    action suspendAgent(
        agentID : UUID,
        reason  : LargeString
    ) returns AgentSuspensionResult;

    @requires: 'Administrator'
    action reactivateAgent(
        agentID : UUID,
        reason  : LargeString
    ) returns AgentSuspensionResult;

    @requires: 'Requester'
    action getAIProposalProviderStatus()
        returns AIProposalProviderStatus;

    @requires: 'Administrator'
    action runSecurityMonitor()
        returns SecurityMonitorResult;

    @requires: 'Administrator'
    action createVerifiedBackups()
        returns BackupOperationResult;

    @requires: 'Administrator'
    action createHostedBackupExport()
        returns HostedBackupExportResult;

    @requires: 'Administrator'
    action getAdminOperationsOverview()
        returns LargeString;

    @requires: 'Requester'
    action generateAIProposal(
        description : LargeString,
        agentID : UUID,
        dataTransferConfirmed : Boolean
    ) returns AIProposalDraftResult;

    @requires: 'Requester'
    action submitAIProposal(
        proposal : LargeString
    ) returns AIProposalResult;


    function getSecurityDashboard() returns LargeString;

}


