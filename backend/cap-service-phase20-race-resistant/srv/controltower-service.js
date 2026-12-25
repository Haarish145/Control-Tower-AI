
import cds from '@sap/cds';
import { getSecurityDashboard } from './lib/security-dashboard-service.js';
import {
    getAuditCheckpointData,
    recordAuditCheckpoint
} from './lib/audit-checkpoint-service.js';
import {
    issueAuthorizationReceipt,
    verifyAuthorizationReceipt
} from './lib/receipt-service.js';
import { createTransactionSnapshot, hashTransactionSnapshot, createRiskContextSnapshot, hashRiskContextSnapshot } from './lib/transaction-integrity.js';
import { executeAuthorizedTransaction } from './lib/sap-execution-boundary.js';
import { parseAIProposal } from './lib/ai-proposal-validator.js';
import {
    AIProposalServiceError,
    getAIProposalConfigurationStatus,
    generateAIProposalDraft
} from './lib/ai-core-proposal-service.js';
import { runSecurityMonitor } from './lib/security-monitor-service.js';
import {
    BackupServiceError,
    createHostedBackupExport,
    createVerifiedBackups
} from './lib/backup-service.js';
import {
    collectOverdueWorkflowReminders,
    getAdminEmailConfiguration
} from './lib/admin-workflow-reminders.js';
import { sendAdminWorkflowReminder } from './lib/admin-reminder-mailer.js';
import { createAdminOperationsOverview } from './lib/admin-operations-overview.js';
import {
    assignedApproverForRequest,
    isAssignedApprover
} from './lib/approval-assignment.js';
import { seedLocalDemoAgent } from './lib/local-demo-agent-seed.js';
import {
    DemoAgentProvisioningError,
    provisionDemoAgent
} from './lib/demo-agent-provisioning.js';
import {
    createDemoAgentLimitSetup,
    DemoAgentLimitSetupError,
    provisionDemoAgentLimitSetup
} from './lib/demo-agent-limit-setups.js';
import { evaluatePolicyAmount } from './lib/policy-amount-decision.js';
import { getExecutionIssuerCandidates } from './lib/auth0-execution-issuer-directory.js';
const { SELECT, UPDATE, INSERT, DELETE } = cds.ql;

const userHasRole = (user, role) =>
    typeof user?.is === 'function' && user.is(role);

const hasAnyRole = (user, roles) =>
    userHasRole(user, 'Administrator') ||
    roles.some(role => userHasRole(user, role));

const userIsAdmin = user => userHasRole(user, 'Administrator');

const userMayEvaluateRequest = (user, actionRequest) =>
    (userHasRole(user, 'Requester') && actionRequest.requestedBy === user.id);

const normalizeExecutionIssuerID = value => {
    if (typeof value !== 'string') return null;
    const normalized = value.trim();
    return normalized.length > 0 && normalized.length <= 120 ? normalized : null;
};

export default class ControlTowerService extends cds.ApplicationService {

    async init() {

       const {
    Agents,
    Permissions,
    Requests,
    RiskAssessments,
    ApprovalRequests,
    ExecutionAuthorizations,
    AutomaticAuthorizationClaims,
    ReceiptConsumptions,
    AuthorizationReceiptInbox,
    AgentSuspensions,
    ControlPolicies,
    PolicyEvaluations
} = this.entities;
const definitions = this.model.definitions;
const DbActionRequest = definitions['controltower.db.ActionRequest'];
const DbRiskAssessment = definitions['controltower.db.RiskAssessment'];
const DbApprovalRequests = definitions['controltower.db.ApprovalRequests'];
const DbExecutionAuthorizations = definitions['controltower.db.ExecutionAuthorizations'];
const DbReceiptConsumptions = definitions['controltower.db.ReceiptConsumptions'];
const DbAuthorizationReceiptInbox = definitions['controltower.db.AuthorizationReceiptInbox'];
const DbControlPolicy = definitions['controltower.db.ControlPolicy'];
const DbPolicyEvaluation = definitions['controltower.db.PolicyEvaluation'];
const AdminWorkflowReminder = definitions['controltower.db.AdminWorkflowReminder'];
let reminderSweepInProgress = false;

const runAdminWorkflowReminderSweep = async () => {
    if (reminderSweepInProgress) return;
    reminderSweepInProgress = true;

    try {
        const now = new Date();
        await cds.db.run(
            DELETE.from(AdminWorkflowReminder).where({ expiresAt: { '<=': now } })
        );

        const [requests, approvals, receiptInbox, consumptions] = await Promise.all([
            cds.db.run(
                SELECT.from(DbActionRequest).columns(
                    'ID',
                    'controlDecision',
                    'assignedExecutionIssuer',
                    'executionIssuerAssignedAt',
                    'createdAt'
                ).where({
                    controlDecision: { in: ['ALLOW', 'APPROVAL_REQUIRED'] },
                })
            ),
            cds.db.run(
                SELECT.from(DbApprovalRequests).columns(
                    'ID',
                    'request_ID',
                    'assignedApprover',
                    'status',
                    'requestedAt',
                    'decidedAt'
                )
            ),
            cds.db.run(
                SELECT.from(DbAuthorizationReceiptInbox).columns(
                    'ID',
                    'request_ID',
                    'jti',
                    'status',
                    'receivedAt',
                    'expiresAt'
                )
            ),
            cds.db.run(
                SELECT.from(DbReceiptConsumptions).columns('request_ID', 'jti')
            ),
        ]);
        const candidates = collectOverdueWorkflowReminders({
            requests,
            approvals,
            receiptInbox,
            consumptions,
            now: now.getTime(),
        });
        const existingReminders = await cds.db.run(
            SELECT.from(AdminWorkflowReminder).columns('reminderKey')
        );
        const knownReminderKeys = new Set(
            existingReminders.map(reminder => reminder.reminderKey)
        );
        const emailConfiguration = getAdminEmailConfiguration();

        for (const candidate of candidates) {
            if (knownReminderKeys.has(candidate.reminderKey)) continue;

            const reminder = {
                ID: cds.utils.uuid(),
                createdAt: now,
                createdBy: 'CONTROLTOWER_REMINDER_SERVICE',
                modifiedAt: now,
                modifiedBy: 'CONTROLTOWER_REMINDER_SERVICE',
                reminderKey: candidate.reminderKey,
                request_ID: candidate.requestID,
                workflow: candidate.workflow,
                reminderNumber: candidate.reminderNumber,
                receivedAt: now,
                expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
                recipient: candidate.recipient,
                title: candidate.title,
                message: candidate.message,
                emailStatus: emailConfiguration.configured
                    ? 'PENDING'
                    : 'NOT_CONFIGURED',
                emailError: emailConfiguration.configured
                    ? null
                    : emailConfiguration.error,
            };

            try {
                await cds.db.run(
                    INSERT.into(AdminWorkflowReminder).entries(reminder)
                );
                knownReminderKeys.add(candidate.reminderKey);
            } catch (insertError) {
                const isUniqueConflict =
                    insertError.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
                    insertError.code === 'SQLITE_CONSTRAINT' ||
                    /unique constraint|duplicate key/i.test(String(insertError.message || ''));
                if (!isUniqueConflict) throw insertError;

                const concurrentReminder = await cds.db.run(
                    SELECT.one.from(AdminWorkflowReminder)
                        .where({ reminderKey: candidate.reminderKey })
                );
                if (!concurrentReminder) throw insertError;
                knownReminderKeys.add(candidate.reminderKey);
            }
        }

        if (emailConfiguration.configured) {
            const retryBefore = new Date(now.getTime() - 15 * 60 * 1000);
            await cds.db.run(
                UPDATE(AdminWorkflowReminder)
                    .set({
                        emailStatus: 'PENDING',
                        emailError: null,
                        modifiedAt: now,
                    })
                    .where({
                        emailStatus: { in: ['NOT_CONFIGURED', 'FAILED', 'SENDING'] },
                        modifiedAt: { '<=': retryBefore },
                        expiresAt: { '>': now },
                    })
            );
        }

        const pendingEmails = await cds.db.run(
            SELECT.from(AdminWorkflowReminder)
                .where({ emailStatus: 'PENDING', expiresAt: { '>': now } })
        );
        for (const reminder of pendingEmails) {
            const claimed = await cds.db.run(
                UPDATE(AdminWorkflowReminder)
                    .set({
                        emailStatus: 'SENDING',
                        modifiedAt: now,
                    })
                    .where({ ID: reminder.ID, emailStatus: 'PENDING' })
            );
            if (claimed !== 1) continue;

            try {
                await sendAdminWorkflowReminder(reminder);
                await cds.db.run(
                    UPDATE(AdminWorkflowReminder)
                        .set({
                            emailStatus: 'SENT',
                            emailError: null,
                            modifiedAt: new Date(),
                        })
                        .where({ ID: reminder.ID, emailStatus: 'SENDING' })
                );
            } catch (mailError) {
                const errorMessage = String(mailError.message || 'SMTP delivery failed')
                    .slice(0, 500);
                await cds.db.run(
                    UPDATE(AdminWorkflowReminder)
                        .set({
                            emailStatus: 'FAILED',
                            emailError: errorMessage,
                            modifiedAt: new Date(),
                        })
                        .where({ ID: reminder.ID, emailStatus: 'SENDING' })
                );
                console.error(
                    `[CONTROLTOWER ADMIN REMINDER] Email delivery failed for ${reminder.reminderKey}: ${errorMessage}`
                );
            }
        }
    } finally {
        reminderSweepInProgress = false;
    }
};

// INTERNAL: Issue a signed receipt and bind its JTI to an authorization
const issueAndBindAuthorizationReceipt = async ({
    authorization,
    requestID,
    transactionHash,
    actionType,
    authorizationType
}) => {
    if (authorization.receiptJTI) {
        return { bound: false, reason: 'RECEIPT_ALREADY_BOUND' };
    }

    const receipt = await issueAuthorizationReceipt({
        requestID,
        transactionHash,
        actionType,
        authorizationType
    });

    const receiptClaims = JSON.parse(
        Buffer.from(receipt.split('.')[1], 'base64url').toString('utf8')
    );

    const receiptJTI = receiptClaims.jti;
    const receiptExpiresAt = new Date(receiptClaims.exp * 1000);

    if (
        !receiptJTI ||
        receiptJTI.length !== 36 ||
        !Number.isFinite(receiptClaims.exp)
    ) {
        throw new Error('Generated authorization receipt claims are invalid');
    }

    const affected = await UPDATE(ExecutionAuthorizations)
        .set({ receiptJTI })
        .where({
            ID: authorization.ID,
            status: 'AUTHORIZED',
            authorizationType,
            receiptJTI: null
        });

    if (affected !== 1) {
        return { bound: false, reason: 'RECEIPT_BINDING_CONFLICT' };
    }

    const savedAuthorization = await SELECT.one
        .from(ExecutionAuthorizations)
        .where({ ID: authorization.ID });

    if (
        !savedAuthorization ||
        savedAuthorization.receiptJTI !== receiptJTI ||
        savedAuthorization.payloadHash !== transactionHash ||
        savedAuthorization.status !== 'AUTHORIZED' ||
        savedAuthorization.authorizationType !== authorizationType
    ) {
        throw new Error('Authorization receipt JTI binding verification failed');
    }

    return {
        bound: true,
        receipt,
        receiptJTI,
        receiptExpiresAt
    };
};

const validateControlEvidence = async (actionRequest, expectedControlDecision) => {
    const transactionHash = hashTransactionSnapshot(
        createTransactionSnapshot(actionRequest)
    );
    const automaticAuthorization = expectedControlDecision === 'ALLOW';
    if (
        !(automaticAuthorization
            ? actionRequest.evaluationDecision === 'ALLOW'
            : ['ALLOW', 'APPROVAL_REQUIRED'].includes(actionRequest.evaluationDecision)) ||
        actionRequest.controlDecision !== expectedControlDecision ||
        !actionRequest.controlReason ||
        !actionRequest.controlledAt ||
        actionRequest.controlTransactionHash !== transactionHash ||
        !actionRequest.controlRiskAssessment_ID
    ) {
        return {
            valid: false,
            reason: `Current policy and ${automaticAuthorization ? 'allow' : 'approval'} control evidence is missing or stale.`,
        };
    }

    const riskAssessment = await SELECT.one
        .from(RiskAssessments)
        .where({ request_ID: actionRequest.ID })
        .orderBy({ assessedAt: 'desc' });
    if (
        !riskAssessment ||
        riskAssessment.ID !== actionRequest.controlRiskAssessment_ID ||
        riskAssessment.transactionHash !== transactionHash ||
        !riskAssessment.riskContextHash
    ) {
        return {
            valid: false,
            reason: 'Current risk assessment does not match the control evidence.',
        };
    }

    const agent = await SELECT.one
        .from(Agents)
        .where({ ID: actionRequest.agent_ID });
    const permissions = await SELECT.from(Permissions)
        .where({
            agent_ID: actionRequest.agent_ID,
            actionType: actionRequest.actionType,
            status: 'ACTIVE',
        });
    if (
        hashRiskContextSnapshot(createRiskContextSnapshot(agent, permissions)) !==
        riskAssessment.riskContextHash
    ) {
        return {
            valid: false,
            reason: 'Agent or permission context changed after the risk assessment.',
        };
    }

    return {
        valid: true,
        transactionHash,
        riskAssessment,
        agent,
    };
};

const validateApprovalControlEvidence = actionRequest =>
    validateControlEvidence(actionRequest, 'APPROVAL_REQUIRED');

const validateAutomaticControlEvidence = actionRequest =>
    validateControlEvidence(actionRequest, 'ALLOW');

// SECURITY: Prevent direct external modifications to authorization records
this.before(['CREATE', 'UPDATE', 'DELETE'], ExecutionAuthorizations, (req) => {
    return req.reject(403, 'ExecutionAuthorizations is read-only. Changes are permitted only through CONTROLTOWER internal authorization workflows.');
});

this.before(['CREATE', 'UPDATE', 'DELETE'], AutomaticAuthorizationClaims, (req) => {
    return req.reject(403, 'AutomaticAuthorizationClaims is read-only. Changes are permitted only through CONTROLTOWER internal authorization workflows.');
});

this.before(['CREATE', 'UPDATE', 'DELETE'], ReceiptConsumptions, (req) => {
    return req.reject(
        403,
        'ReceiptConsumptions is read-only. Receipt consumption is permitted only through the CONTROLTOWER verification workflow.'
    );
});

this.before(['CREATE', 'UPDATE', 'DELETE'], AuthorizationReceiptInbox, (req) => {
    return req.reject(
        403,
        'AuthorizationReceiptInbox is read-only. Receipt handoff is managed by CONTROLTOWER workflows.'
    );
});

this.before(['CREATE', 'UPDATE', 'DELETE'], Agents, (req) => req.reject(403, 'Agents are read-only through the public service. Use an authorized administration workflow.'));

this.before(['CREATE', 'UPDATE', 'DELETE'], Permissions, (req) => req.reject(403, 'Permissions are read-only through the public service. Use an authorized administration workflow.'));

this.before(['CREATE', 'UPDATE', 'DELETE'], RiskAssessments, (req) => req.reject(403, 'RiskAssessments are read-only through the public service. Use the evaluateRisk workflow.'));

this.before('READ', ApprovalRequests, req => {
    if (userIsAdmin(req.user)) return;
    const assignedTo = assignedApproverForRequest() === 'ROLE:ApprovalManager'
        ? 'ROLE:ApprovalManager'
        : req.user.id;
    req.query.where({ assignedApprover: assignedTo });
});

this.before('READ', ExecutionAuthorizations, req => {
    if (userIsAdmin(req.user)) return;
    req.query.where({ createdBy: req.user.id });
});

this.before('READ', ReceiptConsumptions, req => {
    if (userIsAdmin(req.user)) return;
    req.query.where({ createdBy: req.user.id });
});

this.before('READ', Agents, req => {
    if (userIsAdmin(req.user)) return;
    req.query.where({ status: 'ACTIVE' });
    req.query.SELECT.columns = [{ ref: ['ID'] }, { ref: ['agentName'] }];
});

this.before('READ', Requests, req => {
    if (userIsAdmin(req.user)) return;
    req.query.where({ requestedBy: req.user.id });
});

this.before('CREATE', Requests, async (req) => {
    if (!req.user?.id) {
        return req.reject(401, 'Authentication required');
    }
    if (!userHasRole(req.user, 'Requester')) {
        return req.reject(403, 'Requester role required to submit action requests');
    }
    const protectedFields = ['ID', 'status', 'evaluationDecision', 'evaluationReason', 'evaluatedAt', 'controlDecision', 'controlReason', 'controlledAt', 'controlTransactionHash', 'controlRiskAssessment_ID', 'assignedExecutionIssuer', 'executionIssuerAssignedAt'];
    const rawRequestBody = req.http?.req?._raw;
    const requestBody = typeof rawRequestBody === 'string'
        ? JSON.parse(rawRequestBody)
        : req.http?.req?.body;
    const submittedData = requestBody &&
        typeof requestBody === 'object' &&
        !Array.isArray(requestBody)
        ? requestBody
        : req.data;
    const suppliedProtectedFields = protectedFields.filter(field =>
        Object.prototype.hasOwnProperty.call(submittedData, field)
    );
    if (suppliedProtectedFields.length > 0) {
        return req.reject(
            403,
            `Protected request fields are managed by CONTROLTOWER workflows: ${suppliedProtectedFields.join(', ')}`
        );
    }
    if (req.data.requestedBy && req.data.requestedBy !== req.user.id) {
        return req.reject(403, 'Request owner must match the authenticated user');
    }
    req.data.requestedBy = req.user.id;
    if (req.data.agent_ID) {
        const agent = await SELECT.one
            .from(Agents)
            .where({ ID: req.data.agent_ID });
        if (!agent) {
            return req.reject(404, 'Agent not found');
        }
        if (agent.status !== 'ACTIVE') {
            return req.reject(403, 'Suspended or inactive agents cannot create executable requests');
        }
    }
    req.data.status = 'SUBMITTED';
});

this.before('UPDATE', Requests, (req) => {
    if (!userIsAdmin(req.user)) {
        return req.reject(403, 'Only administrators may update requests through the management workflow.');
    }
    const protectedFields = ['status', 'evaluationDecision', 'evaluationReason', 'evaluatedAt', 'controlDecision', 'controlReason', 'controlledAt', 'controlTransactionHash', 'controlRiskAssessment_ID', 'assignedExecutionIssuer', 'executionIssuerAssignedAt'];
    if (protectedFields.some(field => Object.prototype.hasOwnProperty.call(req.data, field))) {
        return req.reject(403, 'Request status and evaluation/control evidence are managed by CONTROLTOWER workflows.');
    }
});

this.before('DELETE', Requests, req =>
    req.reject(403, 'Action requests cannot be deleted; retain them for audit history.')
);

// APPROVAL LOCK: Prevent changes to approved transactions
this.before('UPDATE', Requests, async (req) => {

    const requestID = req.data.ID;

    if (!requestID) {
        return req.reject(400, 'Request ID is required');
    }

    const existingRequest = await SELECT.one
        .from(Requests)
        .where({ ID: requestID });

    if (!existingRequest) {
        return req.reject(404, 'Transaction not found');
    }

    const approval = await SELECT.one
        .from(ApprovalRequests)
        .where({
            request_ID: requestID,
            status: { in: ['APPROVED', 'INTEGRITY_FAILED'] }
        });


// AUTOMATIC AUTHORIZATION LOCK
const automaticAuthorization = await SELECT.one
    .from(ExecutionAuthorizations)
    .where({
        request_ID: requestID,
        status: 'AUTHORIZED'
    });

if (automaticAuthorization) {
    return req.reject(
        403,
        'Transaction is locked because automatic authorization has been completed. Create a new action request for changes.'
    );
}


    if (approval) {
        return req.reject(
            403,
            'Transaction is locked because its approval has been decided. Create a new action request for changes.'
        );
    }

    // AUTOMATIC POLICY EVALUATION INVALIDATION
const relevantFields = [
    'requestedBy',
    'agent_ID',
    'actionType',
    'payload',
    'amount',
    'currency'
];

const transactionFieldChanged = relevantFields.some(field =>
    Object.prototype.hasOwnProperty.call(req.data, field)
);

if (transactionFieldChanged) {

    const updatedRequest = {
        ...existingRequest,
        ...req.data
    };

    const previousHash = hashTransactionSnapshot(
        createTransactionSnapshot(existingRequest)
    );

    const updatedHash = hashTransactionSnapshot(
        createTransactionSnapshot(updatedRequest)
    );

    if (previousHash !== updatedHash) {

    // Invalidate policy evaluation
    req.data.evaluationDecision = null;
    req.data.evaluationReason = null;
    req.data.evaluatedAt = null;

    // Invalidate combined control evidence
    req.data.controlDecision = null;
    req.data.controlReason = null;
    req.data.controlledAt = null;
    req.data.controlTransactionHash = null;
    req.data.controlRiskAssessment_ID = null;

}
}
});


        
this.on('evaluateRequest', async (req) => {

    const { requestID } = req.data;

    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: requestID });

    if (!actionRequest) {
        return req.reject(404, 'Action request not found');
    }
    if (!userMayEvaluateRequest(req.user, actionRequest)) {
        return req.reject(403, 'Requesters may evaluate only their own action requests');
    }

    let decision = 'DENY';
    let reason = '';
    let permissionID = null;
    let selectedPolicy = null;

    // 1. Verify agent
    const agent = await SELECT.one
        .from(Agents)
        .where({ ID: actionRequest.agent_ID });

    if (!agent) {
        reason = 'Agent is not registered';
    }
    else if (agent.status !== 'ACTIVE') {
        reason = 'Agent is not active';
    }
    else {

        // 2. Retrieve ALL matching active permissions
        const permissions = await SELECT.from(Permissions)
            .where({
                agent_ID: agent.ID,
                actionType: actionRequest.actionType,
                status: 'ACTIVE'
            });

        if (permissions.length === 0) {
            reason = 'No matching active permission found';
        }
        else {

            const today = new Date()
                .toISOString()
                .slice(0, 10);

            // 3. Find permissions valid today
            const validPermissions = permissions.filter(p => {

                const from = String(p.validFrom || '').slice(0, 10);
                const to = String(p.validTo || '').slice(0, 10);

                return from && to &&
                    today >= from && today <= to;
            });

            if (validPermissions.length === 0) {
                reason = 'Permission is outside its validity period';
            }
            else {

                // 4. Match transaction currency
                const currencyPermissions = validPermissions.filter(
                    p => p.currency === actionRequest.currency
                );

                if (currencyPermissions.length === 0) {
                    reason = 'Transaction currency does not match permission';
                }
                else {

                    // 5. Find a permission covering the amount
                    const eligiblePermission = currencyPermissions
                        .filter(p =>
                            Number(p.maxAmount) >=
                            Number(actionRequest.amount)
                        )
                        .sort((a, b) =>
                            Number(a.maxAmount) - Number(b.maxAmount)
                        )[0];

                    if (!eligiblePermission) {
                        reason = 'Transaction exceeds all permitted amounts';
                    }
                    else {

                        decision = 'ALLOW';
                        permissionID = eligiblePermission.ID;

                        reason =
                            'Agent, permission, validity, currency and amount checks passed';
                    }
                }

                if (decision === 'ALLOW') {
                    const today = new Date().toISOString().slice(0, 10);
                    const matchingPolicies = await SELECT
                        .from(DbControlPolicy)
                        .where({
                            actionType: actionRequest.actionType,
                            status: 'ACTIVE',
                            currency: actionRequest.currency
                        })
                        .orderBy({ effectiveFrom: 'desc' });
                    selectedPolicy = matchingPolicies.find(policy =>
                        policy.agent_ID === actionRequest.agent_ID
                    ) ?? matchingPolicies.find(policy => !policy.agent_ID);

                    if (!selectedPolicy) {
                        decision = 'DENY';
                        reason = 'No applicable active policy found';
                    } else {
                        const effectiveFrom = String(selectedPolicy.effectiveFrom || '').slice(0, 10);
                        const effectiveTo = selectedPolicy.effectiveTo
                            ? String(selectedPolicy.effectiveTo).slice(0, 10)
                            : null;

                        if (
                            !effectiveFrom ||
                            today < effectiveFrom ||
                            (effectiveTo && today > effectiveTo)
                        ) {
                            decision = 'DENY';
                            reason = 'Applicable policy is outside its effective period';
                        } else if (selectedPolicy.blocked) {
                            decision = 'DENY';
                            reason = selectedPolicy.reason || 'Policy blocks this action';
                        } else {
                            const amountDecision = evaluatePolicyAmount({
                                amount: actionRequest.amount,
                                minimumAmount: selectedPolicy.minimumAmount,
                                maximumAmount: selectedPolicy.maximumAmount,
                                approvalAboveAmount: selectedPolicy.approvalAboveAmount,
                                allowFrom: selectedPolicy.allowFrom,
                                allowTo: selectedPolicy.allowTo,
                                approvalFrom: selectedPolicy.approvalFrom,
                                approvalTo: selectedPolicy.approvalTo,
                                denyFrom: selectedPolicy.denyFrom,
                                denyTo: selectedPolicy.denyTo,
                                policyVersion: selectedPolicy.policyVersion,
                                currency: actionRequest.currency,
                            });
                            decision = amountDecision.decision;
                            reason = amountDecision.reason;
                        }
                    }
                }
            }
        }
    }

    // 6. Save evaluation only if the original transaction is unchanged
    const affected = await UPDATE(Requests)
        .set({
            evaluationDecision: decision,
            evaluationReason: reason,
            evaluatedAt: new Date(),
            controlDecision: null,
            controlReason: null,
            controlledAt: null,
            controlTransactionHash: null,
            controlRiskAssessment_ID: null
        })
        .where({
            ID: requestID,
            requestedBy: actionRequest.requestedBy,
            agent_ID: actionRequest.agent_ID,
            actionType: actionRequest.actionType,
            payload: actionRequest.payload,
            amount: actionRequest.amount,
            currency: actionRequest.currency
        });

    if (affected !== 1) {
        return req.reject(409, "Transaction changed during policy evaluation; no evaluation evidence was saved.");
    }

    const policyEvaluationID = cds.utils.uuid();
    const policyTransactionHash = hashTransactionSnapshot(
        createTransactionSnapshot(actionRequest)
    );
    const policySnapshot = selectedPolicy
        ? JSON.stringify({
            ID: selectedPolicy.ID,
            actionType: selectedPolicy.actionType,
            agent_ID: selectedPolicy.agent_ID ?? null,
            policyVersion: selectedPolicy.policyVersion,
            status: selectedPolicy.status,
            effectiveFrom: selectedPolicy.effectiveFrom,
            effectiveTo: selectedPolicy.effectiveTo,
            currency: selectedPolicy.currency,
            minimumAmount: selectedPolicy.minimumAmount,
            maximumAmount: selectedPolicy.maximumAmount,
            approvalAboveAmount: selectedPolicy.approvalAboveAmount,
            allowFrom: selectedPolicy.allowFrom,
            allowTo: selectedPolicy.allowTo,
            approvalFrom: selectedPolicy.approvalFrom,
            approvalTo: selectedPolicy.approvalTo,
            denyFrom: selectedPolicy.denyFrom,
            denyTo: selectedPolicy.denyTo,
            blocked: selectedPolicy.blocked,
            reason: selectedPolicy.reason,
        })
        : '';

    await INSERT.into(DbPolicyEvaluation).entries({
        ID: policyEvaluationID,
        request_ID: requestID,
        policy_ID: selectedPolicy?.ID ? String(selectedPolicy.ID) : '',
        policyVersion: selectedPolicy?.policyVersion || 'NO-APPLICABLE-POLICY',
        policySnapshot,
        decision: String(decision),
        reason: String(reason),
        transactionHash: String(policyTransactionHash),
        evaluatedAt: new Date().toISOString()
    });

    const savedPolicyEvaluation = await SELECT.one
        .from(DbPolicyEvaluation)
        .where({ ID: policyEvaluationID });

    if (
        !savedPolicyEvaluation ||
        savedPolicyEvaluation.decision !== decision ||
        savedPolicyEvaluation.transactionHash !== policyTransactionHash
    ) {
        return req.reject(409, 'Policy evaluation evidence could not be verified');
    }

    return {
        decision,
        reason,
        permissionID
    };

});



this.on('evaluateRisk', async (req) => {

    const { requestID } = req.data;

    // 1. Retrieve request
    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: requestID });

    if (!actionRequest) {
        return req.reject(404, 'Action request not found');
    }
    if (!userMayEvaluateRequest(req.user, actionRequest)) {
        return req.reject(403, 'Requesters may evaluate only their own action requests');
    }

    let score = 0;
    const factors = [];

    const amount = Number(actionRequest.amount);

    // 2. Transaction amount risk
    if (amount <= 10000) {
        score += 5;
        factors.push('LOW_AMOUNT_RISK: +5');
    }
    else if (amount <= 25000) {
        score += 15;
        factors.push('MODERATE_AMOUNT_RISK: +15');
    }
    else if (amount <= 50000) {
        score += 25;
        factors.push('HIGH_AMOUNT_RISK: +25');
    }
    else {
        score += 40;
        factors.push('VERY_HIGH_AMOUNT_RISK: +40');
    }

    // 3. Agent validation
    const agent = await SELECT.one
        .from(Agents)
        .where({ ID: actionRequest.agent_ID });

    
if (!agent) {
    score += 25;
    factors.push('AGENT_NOT_REGISTERED: +25');
}
else if (agent.status !== 'ACTIVE') {
    score += 25;
    factors.push('INACTIVE_AGENT: +25');
}
else if (agent.riskLevel === 'HIGH') {
    score += 20;
    factors.push('HIGH_RISK_AGENT: +20');
}
else if (agent.riskLevel === 'CRITICAL') {
    score += 25;
    factors.push('CRITICAL_RISK_AGENT: +25');
}


    // 4. Retrieve all matching active permissions
    const permissions = await SELECT.from(Permissions)
        .where({
            agent_ID: actionRequest.agent_ID,
            actionType: actionRequest.actionType,
            status: 'ACTIVE'
        });

    const riskContextSnapshot = createRiskContextSnapshot(agent, permissions);
    const riskContextHash = hashRiskContextSnapshot(riskContextSnapshot);

    const today = new Date()
        .toISOString()
        .slice(0, 10);

    // 5. Check permission validity
    const validPermissions = permissions.filter(p => {

        const from = String(p.validFrom || '').slice(0, 10);
        const to = String(p.validTo || '').slice(0, 10);

        return from && to &&
            today >= from && today <= to;
    });

    // 6. Check currency
    const currencyPermissions = validPermissions.filter(
        p => p.currency === actionRequest.currency
    );

    // 7. Find a permission covering the transaction amount
    const eligiblePermission = currencyPermissions
        .filter(p =>
            Number(p.maxAmount) >= amount
        )
        .sort((a, b) =>
            Number(a.maxAmount) - Number(b.maxAmount)
        )[0];

    // 8. Add permission-related risk
    if (permissions.length === 0) {
        score += 25;
        factors.push('NO_ACTIVE_PERMISSION: +25');
    }
    else if (validPermissions.length === 0) {
        score += 20;
        factors.push('EXPIRED_OR_INVALID_PERMISSION: +20');
    }
    else if (currencyPermissions.length === 0) {
        score += 20;
        factors.push('CURRENCY_MISMATCH: +20');
    }
    else if (!eligiblePermission) {
        score += 20;
        factors.push('PERMISSION_AMOUNT_EXCEEDED: +20');
    }

    // 9. Cap score
    score = Math.min(score, 100);

    // 10. Determine risk level
    let riskLevel;

    if (score < 25) {
        riskLevel = 'LOW';
    }
    else if (score < 50) {
        riskLevel = 'MEDIUM';
    }
    else if (score < 75) {
        riskLevel = 'HIGH';
    }
    else {
        riskLevel = 'CRITICAL';
    }

    // 11. Save assessment with transaction snapshot hash
const transactionSnapshot = createTransactionSnapshot(actionRequest);
const transactionHash = hashTransactionSnapshot(transactionSnapshot);

const latestRequest = await SELECT.one.from(Requests).where({ ID: requestID });
if (!latestRequest || hashTransactionSnapshot(createTransactionSnapshot(latestRequest)) !== transactionHash) {
    return req.reject(409, 'Transaction changed during risk evaluation; no risk assessment was saved.');
}

const latestAgent = await SELECT.one.from(Agents).where({ ID: actionRequest.agent_ID });
const latestPermissions = await SELECT.from(Permissions).where({ agent_ID: actionRequest.agent_ID, actionType: actionRequest.actionType, status: 'ACTIVE' });
const latestRiskContextHash = hashRiskContextSnapshot(createRiskContextSnapshot(latestAgent, latestPermissions));
if (latestRiskContextHash !== riskContextHash) {
    return req.reject(409, 'Agent or permission context changed during risk evaluation; no risk assessment was saved.');
}

await INSERT.into(RiskAssessments).entries({
    request_ID: requestID,
    riskScore: score,
    riskLevel: riskLevel,
    riskFactors: JSON.stringify(factors),
    assessedAt: new Date(),
    transactionHash: transactionHash,
    riskContextHash: riskContextHash
});

    // 12. Return result
    return {
        riskScore: score,
        riskLevel: riskLevel,
        riskFactors: JSON.stringify(factors)
    };

});


this.on('evaluateControl', async (req) => {

    const { requestID } = req.data;

    // 1. Retrieve the action request
    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: requestID });

    if (!actionRequest) {
        return req.reject(404, 'Action request not found');
    }
    if (!userMayEvaluateRequest(req.user, actionRequest)) {
        return req.reject(403, 'Requesters may evaluate only their own action requests');
    }

    // 2. Require a completed policy evaluation
    if (!actionRequest.evaluationDecision) {
        return req.reject(
            400,
            'Evaluate policy before combined control'
        );
    }

    // 3. Retrieve the latest risk assessment
    const riskAssessment = await SELECT.one
        .from(RiskAssessments)
        .where({ request_ID: requestID })
        .orderBy({ assessedAt: 'desc' });

    if (!riskAssessment) {
        return req.reject(
            400,
            'Risk assessment is required'
        );
    }
    // 3A. Verify risk assessment belongs to current transaction
const currentTransactionHash =
    hashTransactionSnapshot(createTransactionSnapshot(actionRequest));

if (
    !riskAssessment.transactionHash ||
    riskAssessment.transactionHash !== currentTransactionHash
) {
    return req.reject(
        409,
        'Risk assessment is stale. Re-evaluate transaction risk before combined control.'
    );
}

    if (!riskAssessment.riskContextHash) {
        return req.reject(409, "Risk assessment has no risk-context fingerprint. Re-evaluate transaction risk.");
    }

    const latestAgent = await SELECT.one.from(Agents).where({ ID: actionRequest.agent_ID });
    const latestPermissions = await SELECT.from(Permissions).where({ agent_ID: actionRequest.agent_ID, actionType: actionRequest.actionType, status: "ACTIVE" });
    const latestRiskContextHash = hashRiskContextSnapshot(createRiskContextSnapshot(latestAgent, latestPermissions));

    if (latestRiskContextHash !== riskAssessment.riskContextHash) {
        return req.reject(409, "Agent or permission context changed. Re-evaluate transaction risk before combined control.");
    }

    const policyDecision = actionRequest.evaluationDecision;
    const riskScore = Number(riskAssessment.riskScore);
    const riskLevel = riskAssessment.riskLevel;

    let decision;
    let reason;

    // 4. Policy DENY always takes priority
    if (policyDecision === 'DENY') {
        decision = 'DENY';
        reason = 'Policy Engine rejected the action';
    }

    // 5. Reject unknown policy decisions
    else if (!['ALLOW', 'APPROVAL_REQUIRED'].includes(policyDecision)) {
        return req.reject(400, 'Unknown policy decision');
    }

    // 6. Combine policy and risk results
    else if (policyDecision === 'APPROVAL_REQUIRED') {
        decision = 'APPROVAL_REQUIRED';
        reason = actionRequest.evaluationReason || 'Policy requires human approval';
    }

    else if (riskLevel === 'HIGH' ||
             riskLevel === 'CRITICAL') {

        decision = 'APPROVAL_REQUIRED';
        reason = 'High-risk action requires human approval';
    }

    else if (riskLevel === 'LOW' ||
             riskLevel === 'MEDIUM') {

        decision = 'ALLOW';
        reason = 'Policy passed and risk is within acceptable level';
    }

    else {
        return req.reject(400, 'Unknown risk classification');
    }


// 7. Automatically create approval for high-risk actions
let approvalID = null;
let assignedApprover = null;

if (decision === 'APPROVAL_REQUIRED') {

    // Find the latest approval for this request
    const existingApproval = await SELECT.one
        .from(ApprovalRequests)
        .where({ request_ID: requestID })
        .orderBy({ requestedAt: 'desc' });

    if (existingApproval) {

        // Reuse an existing pending approval
        if (existingApproval.status === 'PENDING') {

            approvalID = existingApproval.ID;
            assignedApprover = existingApproval.assignedApprover;

        }

        // Do not reopen an already decided approval
        else if (
            existingApproval.status === 'APPROVED' ||
            existingApproval.status === 'REJECTED'
        ) {

            return req.reject(
                409,
                'Approval already decided. Create a new action request for a new approval cycle.'
            );

        }

    }

    else {

        // Create a new approval request
        const newApprovalID = cds.utils.uuid();
        const approver = assignedApproverForRequest();

        try {
            await INSERT.into(ApprovalRequests).entries({
                ID: newApprovalID,
                request_ID: requestID,
                requestedBy: actionRequest.requestedBy,
                assignedApprover: approver,
                status: 'PENDING',
                comments: null,
                requestedAt: new Date(),
                decidedAt: null,
                decision: null
            });

            approvalID = newApprovalID;
            assignedApprover = approver;
        } catch (insertError) {
            const insertErrorMessage = String(insertError.message || '');
            const isUniqueConflict = insertError.code === 'SQLITE_CONSTRAINT_UNIQUE' || insertError.code === 'SQLITE_CONSTRAINT' || (insertError.code === 'ERR_SQLITE_ERROR' && /UNIQUE constraint failed/i.test(insertErrorMessage));
            if (!isUniqueConflict) throw insertError;

            const concurrentApproval = await SELECT.one
                .from(ApprovalRequests)
                .where({ request_ID: requestID, status: 'PENDING' });

            if (!concurrentApproval) throw insertError;
            approvalID = concurrentApproval.ID;
            assignedApprover = concurrentApproval.assignedApprover;
        }

    }
}

// 8. Persist combined control decision and its evidence
const finalAgent = await SELECT.one.from(Agents).where({ ID: actionRequest.agent_ID });
const finalPermissions = await SELECT.from(Permissions).where({ agent_ID: actionRequest.agent_ID, actionType: actionRequest.actionType, status: "ACTIVE" });
const finalRiskContextHash = hashRiskContextSnapshot(createRiskContextSnapshot(finalAgent, finalPermissions));

if (finalRiskContextHash !== riskAssessment.riskContextHash) {
    return req.reject(409, "Agent or permission context changed during approval processing; combined control was not persisted.");
}

const controlledAt = new Date();

await UPDATE(Requests)
    .set({
        controlDecision: decision,
        controlReason: reason,
        controlledAt: controlledAt,
        controlTransactionHash: currentTransactionHash,
        controlRiskAssessment_ID: riskAssessment.ID
    })
    .where({ ID: requestID });

// 9. Read back and verify persisted evidence
const savedRequest = await SELECT.one
    .from(Requests)
    .where({ ID: requestID });

if (
    !savedRequest ||
    savedRequest.controlDecision !== decision ||
    savedRequest.controlTransactionHash !== currentTransactionHash ||
    savedRequest.controlRiskAssessment_ID !== riskAssessment.ID ||
    !savedRequest.controlledAt
) {
    return req.reject(
        409,
        'Combined control decision evidence could not be verified'
    );
}

// 10. Return combined decision
return {
    decision,
    reason,
    riskScore,
    riskLevel,
    approvalID,
    assignedApprover
};


});

this.on('assignExecutionIssuer', async (req) => {
    if (!userIsAdmin(req.user)) {
        return req.reject(403, 'Administrator role required to assign an execution issuer');
    }

    const { requestID } = req.data;
    const issuerID = normalizeExecutionIssuerID(req.data.issuerID);
    if (!issuerID) {
        return req.reject(400, 'A valid execution issuer user ID is required');
    }

    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: requestID });
    if (!actionRequest) {
        return req.reject(404, 'Action request not found');
    }
    if (!['ALLOW', 'APPROVAL_REQUIRED'].includes(actionRequest.controlDecision)) {
        return req.reject(409, 'Evaluate policy, risk, and combined controls before assigning an execution issuer');
    }
    if (actionRequest.assignedExecutionIssuer) {
        if (actionRequest.assignedExecutionIssuer === issuerID) {
            return {
                requestID,
                assignedExecutionIssuer: issuerID,
                status: 'ASSIGNED'
            };
        }
        return req.reject(409, 'An execution issuer is already assigned to this request');
    }

    const existingAuthorization = await SELECT.one
        .from(ExecutionAuthorizations)
        .where({ request_ID: requestID, status: 'AUTHORIZED' });
    if (existingAuthorization) {
        return req.reject(409, 'Execution issuer cannot be assigned after authorization');
    }

    let executionIssuerCandidates;
    try {
        executionIssuerCandidates = await getExecutionIssuerCandidates({
            mockedAuth: cds.env.requires.auth?.kind === 'mocked',
            mockUsers: cds.env.requires.auth?.users,
        });
    } catch (error) {
        return req.reject(503, error.message);
    }
    if (!executionIssuerCandidates.includes(issuerID)) {
        return req.reject(400, 'The selected user does not have the Execution Issuer permission');
    }

    const assignedAt = new Date();
    const affected = await UPDATE(Requests)
        .set({
            assignedExecutionIssuer: issuerID,
            executionIssuerAssignedAt: assignedAt,
        })
        .where({
            ID: requestID,
            assignedExecutionIssuer: null,
            controlDecision: { in: ['ALLOW', 'APPROVAL_REQUIRED'] }
        });
    if (affected !== 1) {
        return req.reject(409, 'Request assignment changed concurrently; refresh and try again');
    }

    const savedRequest = await SELECT.one
        .from(Requests)
        .where({ ID: requestID });
    if (
        !savedRequest ||
        savedRequest.assignedExecutionIssuer !== issuerID ||
        !savedRequest.executionIssuerAssignedAt
    ) {
        return req.reject(409, 'Execution issuer assignment could not be verified');
    }

    return {
        requestID,
        assignedExecutionIssuer: issuerID,
        status: 'ASSIGNED'
    };
});


this.on('getApprovalReview', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    if (!hasAnyRole(authenticatedUser, ['ApprovalManager'])) {
        return req.reject(403, 'ApprovalManager role required');
    }

    const approval = await SELECT.one
        .from(ApprovalRequests)
        .where({ ID: req.data.approvalID });

    if (!approval) {
        return req.reject(404, 'Approval request not found');
    }
    if (
        !userIsAdmin(authenticatedUser) &&
        !isAssignedApprover(approval, authenticatedUser)
    ) {
        return req.reject(403, 'You are not the assigned approver');
    }

    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: approval.request_ID });
    if (!actionRequest) {
        return req.reject(404, 'Business transaction not found');
    }

    const controlEvidence = await validateApprovalControlEvidence(actionRequest);
    if (!controlEvidence.valid) {
        return req.reject(409, `Approval review blocked: ${controlEvidence.reason}`);
    }

    let payload;
    try {
        payload = typeof actionRequest.payload === 'string'
            ? JSON.parse(actionRequest.payload)
            : actionRequest.payload;
    } catch {
        return req.reject(409, 'Request purpose is unavailable because its payload is invalid.');
    }
    if (!payload || typeof payload.purpose !== 'string' || !payload.purpose.trim()) {
        return req.reject(409, 'Request purpose is missing; the approval cannot be reviewed.');
    }

    const agent = await SELECT.one
        .from(Agents)
        .where({ ID: actionRequest.agent_ID });
    if (!agent) {
        return req.reject(409, 'Required agent or risk review evidence is unavailable.');
    }
    const riskAssessment = controlEvidence.riskAssessment;

    return {
        approvalID: approval.ID,
        requestID: actionRequest.ID,
        approvalStatus: approval.status,
        requestedBy: actionRequest.requestedBy,
        assignedExecutionIssuer: actionRequest.assignedExecutionIssuer,
        agentName: agent.agentName,
        actionType: actionRequest.actionType,
        amount: actionRequest.amount,
        currency: actionRequest.currency,
        purpose: payload.purpose,
        policyDecision: actionRequest.evaluationDecision,
        policyReason: actionRequest.evaluationReason,
        controlDecision: actionRequest.controlDecision,
        controlReason: actionRequest.controlReason,
        riskScore: riskAssessment.riskScore,
        riskLevel: riskAssessment.riskLevel,
        riskFactors: riskAssessment.riskFactors,
    };
});


this.on('getExecutionIssuerQueue', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    if (!userHasRole(authenticatedUser, 'ExecutionIssuer')) {
        return req.reject(403, 'ExecutionIssuer role required');
    }

    const assignedRequests = await SELECT.from(Requests)
        .where({ assignedExecutionIssuer: authenticatedUser.id })
        .orderBy({ createdAt: 'desc' })
        .limit(50);

    const items = [];
    for (const actionRequest of assignedRequests) {
        const approval = await SELECT.one
            .from(ApprovalRequests)
            .where({ request_ID: actionRequest.ID })
            .orderBy({ requestedAt: 'desc' });

        if (approval?.status === 'PENDING') {
            items.push({
                approvalID: approval.ID,
                requestID: actionRequest.ID,
                approvalStatus: approval.status,
                workflowStatus: 'WAITING_FOR_APPROVAL',
                requestedBy: actionRequest.requestedBy,
                assignedExecutionIssuer: actionRequest.assignedExecutionIssuer,
                actionType: actionRequest.actionType,
                amount: actionRequest.amount,
                currency: actionRequest.currency,
                canAuthorize: false,
                reason: 'Waiting for an Approval Manager decision before execution authorization.',
            });
            continue;
        }

        if (approval?.status === 'APPROVED') {
            const existingAuthorization = await SELECT.one
                .from(ExecutionAuthorizations)
                .where({
                    request_ID: actionRequest.ID,
                    authorizationType: 'MANAGER_APPROVED',
                    status: 'AUTHORIZED',
                });
            if (existingAuthorization) continue;

            const agent = await SELECT.one
                .from(Agents)
                .where({ ID: actionRequest.agent_ID });
            const controlEvidence = await validateApprovalControlEvidence(actionRequest);
            const currentTransactionHash = hashTransactionSnapshot(
                createTransactionSnapshot(actionRequest)
            );
            const approvedPayloadHash = approval.approvedPayload
                ? hashTransactionSnapshot(approval.approvedPayload)
                : '';

            let purpose = '';
            let purposeValid = false;
            try {
                const payload = typeof actionRequest.payload === 'string'
                    ? JSON.parse(actionRequest.payload)
                    : actionRequest.payload;
                if (typeof payload?.purpose === 'string' && payload.purpose.trim()) {
                    purpose = payload.purpose;
                    purposeValid = true;
                }
            } catch {
                purposeValid = false;
            }

            let reason = '';
            if (!purposeValid) {
                reason = 'Request purpose is unavailable; execution authorization is blocked.';
            } else if (!approval.payloadHash || approval.payloadHash !== currentTransactionHash ||
                       approval.payloadHash !== approvedPayloadHash) {
                reason = 'Manager approval does not match the current request; execution authorization is blocked.';
            } else if (!controlEvidence.valid) {
                reason = controlEvidence.reason;
            } else if (!agent || agent.status !== 'ACTIVE') {
                reason = 'Agent is suspended or inactive; execution authorization is blocked.';
            }

            items.push({
                approvalID: approval.ID,
                requestID: actionRequest.ID,
                approvalStatus: approval.status,
                authorizationType: 'MANAGER_APPROVED',
                requestedBy: actionRequest.requestedBy,
                assignedExecutionIssuer: actionRequest.assignedExecutionIssuer,
                actionType: actionRequest.actionType,
                amount: actionRequest.amount,
                currency: actionRequest.currency,
                purpose,
                agentName: agent?.agentName || '',
                approvedAt: approval.decidedAt,
                managerComments: approval.comments || '',
                riskLevel: controlEvidence.riskAssessment?.riskLevel || '',
                canAuthorize: !reason,
                reason,
            });
            continue;
        }

        if (approval ||
            actionRequest.evaluationDecision !== 'ALLOW' ||
            actionRequest.controlDecision !== 'ALLOW') {
            continue;
        }

        const existingAuthorization = await SELECT.one
            .from(ExecutionAuthorizations)
            .where({
                request_ID: actionRequest.ID,
                authorizationType: 'AUTOMATIC',
            })
            .orderBy({ authorizedAt: 'desc' });
        if (existingAuthorization?.status === 'AUTHORIZED') continue;

        const existingClaim = await SELECT.one
            .from(AutomaticAuthorizationClaims)
            .where({ request_ID: actionRequest.ID });
        const controlEvidence = await validateAutomaticControlEvidence(actionRequest);
        const { agent, riskAssessment } = controlEvidence;

        let reason = '';
        if (!controlEvidence.valid) {
            reason = controlEvidence.reason;
        } else if (!['LOW', 'MEDIUM'].includes(riskAssessment.riskLevel)) {
            reason = 'Automatic authorization is restricted to LOW and MEDIUM risk.';
        } else if (!agent || agent.status !== 'ACTIVE') {
            reason = 'Agent is suspended or inactive; execution authorization is blocked.';
        } else if (existingAuthorization) {
            reason = 'An automatic authorization exists but is not in an executable state.';
        } else if (existingClaim) {
            reason = 'An automatic authorization claim already exists; execution is blocked.';
        }

        items.push({
            approvalID: null,
            requestID: actionRequest.ID,
            approvalStatus: 'NOT_REQUIRED',
            authorizationType: 'AUTOMATIC',
            requestedBy: actionRequest.requestedBy,
            assignedExecutionIssuer: actionRequest.assignedExecutionIssuer,
            actionType: actionRequest.actionType,
            amount: actionRequest.amount,
            currency: actionRequest.currency,
            agentName: agent?.agentName || '',
            riskLevel: riskAssessment?.riskLevel || '',
            canAuthorize: !reason,
            reason,
        });
    }

    return JSON.stringify(items);
});

this.on('getExecutionIssuerCandidates', async (req) => {
    if (!userIsAdmin(req.user)) {
        return req.reject(403, 'Administrator role required to list execution issuers');
    }

    try {
        const candidates = await getExecutionIssuerCandidates({
            mockedAuth: cds.env.requires.auth?.kind === 'mocked',
            mockUsers: cds.env.requires.auth?.users,
        });
        return JSON.stringify(candidates);
    } catch (error) {
        return req.reject(503, error.message);
    }
});



this.on('approveApproval', async (req) => {

    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    if (!userHasRole(authenticatedUser, 'ApprovalManager')) {
        return req.reject(403, 'ApprovalManager role required');
    }
    const authenticatedApproverID = authenticatedUser.id;
    if (req.data.approverID !== authenticatedApproverID) {
        return req.reject(403, 'Approver identity does not match authenticated user');
    }

    const { approvalID, approverID, comments } = req.data;

    // 1. Find approval record
    const approval = await SELECT.one
        .from(ApprovalRequests)
        .where({ ID: approvalID });

    if (!approval) {
        return req.reject(404, 'Approval request not found');
    }

    // 2. Only pending approvals can be decided
    if (approval.status !== 'PENDING') {
        return req.reject(400, 'Approval is no longer pending');
    }

    // 3. Verify assigned approver
    if (!isAssignedApprover(approval, authenticatedUser)) {
        return req.reject(403, 'You are not the assigned approver');
    }

    // 4. Prevent self-approval
    if (approval.requestedBy === authenticatedApproverID) {
        return req.reject(403, 'Self-approval is not allowed');
    }

    // 5. Retrieve original business transaction
    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: approval.request_ID });

    if (!actionRequest) {
        return req.reject(404, 'Business transaction not found');
    }

    const controlEvidence = await validateApprovalControlEvidence(actionRequest);
    if (!controlEvidence.valid) {
        return req.reject(409, `Approval blocked: ${controlEvidence.reason}`);
    }

    const transactionAgent = await SELECT.one
        .from(Agents)
        .where({ ID: actionRequest.agent_ID });
    if (!transactionAgent || transactionAgent.status !== 'ACTIVE') {
        return req.reject(403, 'Agent is suspended or inactive; execution authorization is blocked');
    }

    // 6. Generate approved transaction snapshot
    const approvedPayload =
        createTransactionSnapshot(actionRequest);

    // 7. Generate SHA-256 hash
    const payloadHash =
        hashTransactionSnapshot(approvedPayload);

    // 8. Save approval and integrity evidence together
    await UPDATE(ApprovalRequests)
        .set({
            status: 'APPROVED',
            decision: 'APPROVED',
            comments: comments || '',
            decidedBy: authenticatedApproverID,
            decidedAt: new Date(),
            approvedPayload: approvedPayload,
            payloadHash: payloadHash
        })
        .where({
            ID: approvalID,
            status: 'PENDING'
        });

    // 9. Retrieve saved result
    const updatedApproval = await SELECT.one
        .from(ApprovalRequests)
        .where({ ID: approvalID });

    if (
        !updatedApproval ||
        updatedApproval.status !== 'APPROVED' ||
        updatedApproval.payloadHash !== payloadHash
    ) {
        return req.reject(
            409,
            'Approval could not be securely finalized'
        );
    }

    return updatedApproval;

});


this.on('rejectApproval', async (req) => {

    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    if (!userHasRole(authenticatedUser, 'ApprovalManager')) {
        return req.reject(403, 'ApprovalManager role required');
    }
    const authenticatedApproverID = authenticatedUser.id;
    if (req.data.approverID !== authenticatedApproverID) {
        return req.reject(403, 'Approver identity does not match authenticated user');
    }

    const { approvalID, approverID, comments } = req.data;

    // 1. Find approval record
    const approval = await SELECT.one
        .from(ApprovalRequests)
        .where({ ID: approvalID });

    if (!approval) {
        return req.reject(404, 'Approval request not found');
    }

    // 2. Only pending requests can be decided
    if (approval.status !== 'PENDING') {
        return req.reject(400, 'Approval is no longer pending');
    }

    // 3. Verify assigned approver
    if (!isAssignedApprover(approval, authenticatedUser)) {
        return req.reject(403, 'You are not the assigned approver');
    }

    // 4. Prevent self-decision
    if (approval.requestedBy === authenticatedApproverID) {
        return req.reject(403, 'Self-decision is not allowed');
    }

    // 5. Update approval
    await UPDATE(ApprovalRequests)
        .set({
            status: 'REJECTED',
            decision: 'REJECTED',
            comments: comments || '',
            decidedBy: authenticatedApproverID,
            decidedAt: new Date()
        })
        .where({
            ID: approvalID,
            status: 'PENDING'
        });

    return await SELECT.one
        .from(ApprovalRequests)
        .where({ ID: approvalID });
});

this.on('verifyTransactionIntegrity', async (req) => {

    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    if (!hasAnyRole(authenticatedUser, ['ApprovalManager'])) {
        return req.reject(403, 'ApprovalManager role required');
    }

    const { approvalID } = req.data;

    // 1. Retrieve approval
    const approval = await SELECT.one
        .from(ApprovalRequests)
        .where({ ID: approvalID });

    if (!approval) {
        return req.reject(404, 'Approval request not found');
    }
    if (
        !userIsAdmin(authenticatedUser) &&
        !isAssignedApprover(approval, authenticatedUser)
    ) {
        return req.reject(403, 'You are not the assigned approver');
    }

    // 2. Verify approval status
    if (approval.status !== 'APPROVED') {
        return req.reject(
            400,
            'Only approved transactions can be verified'
        );
    }

    // 3. Check integrity evidence exists
    if (!approval.approvedPayload || !approval.payloadHash) {
        return req.reject(
            400,
            'Approved transaction snapshot or hash is missing'
        );
    }

    // 4. Retrieve current transaction
    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: approval.request_ID });

    if (!actionRequest) {
        return req.reject(404, 'Business transaction not found');
    }

    // 5. Reconstruct current snapshot
    const currentSnapshot =
        createTransactionSnapshot(actionRequest);

    // 6. Calculate current hash
    const actualHash =
        hashTransactionSnapshot(currentSnapshot);

    // 7. Verify stored snapshot and hash
    const snapshotHash =
        hashTransactionSnapshot(approval.approvedPayload);

    const evidenceValid =
        snapshotHash === approval.payloadHash;

    const transactionValid =
        actualHash === approval.payloadHash;

    
    const valid = evidenceValid && transactionValid;

    const reason = !evidenceValid
        ? 'Stored approval evidence integrity check failed'
        : !transactionValid
            ? 'Transaction changed after manager approval'
            : 'Transaction integrity verified successfully';

    // 8. Mark approval as failed if integrity validation fails
    if (!valid) {
        await UPDATE(ApprovalRequests)
            .set({
                status: 'INTEGRITY_FAILED',
                comments: `${approval.comments || ''}\nINTEGRITY FAILURE: ${reason}`
            })
            .where({
                ID: approvalID,
                status: 'APPROVED'
            });
    }

    // 9. Return verification result
    return {
        valid,
        reason,
        expectedHash: approval.payloadHash,
        actualHash
    };

});


this.on('authorizeExecution', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, "Authentication required");
    }
    if (!userHasRole(authenticatedUser, 'ExecutionIssuer')) {
        return req.reject(403, "ExecutionIssuer role required");
    }


    const { approvalID } = req.data;

    // 1. Retrieve approval
    const approval = await SELECT.one
        .from(ApprovalRequests)
        .where({ ID: approvalID });

    if (!approval) {
        return req.reject(404, 'Approval request not found');
    }

    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: approval.request_ID });

    if (!actionRequest) {
        return req.reject(404, 'Business transaction not found');
    }
    if (actionRequest.assignedExecutionIssuer !== authenticatedUser.id) {
        return req.reject(403, 'Action request is assigned to another execution issuer');
    }

    // 2. Approval must be APPROVED
    if (approval.status !== 'APPROVED') {
        return {
            allowed: false,
            status: approval.status,
            reason: 'Execution blocked: approval is not in APPROVED status',
            expectedHash: approval.payloadHash || '',
            actualHash: ''
        };
    }

    const controlEvidence = await validateApprovalControlEvidence(actionRequest);
    if (!controlEvidence.valid) {
        return {
            allowed: false,
            status: 'CONTROL_EVIDENCE_INVALID',
            reason: controlEvidence.reason,
            expectedHash: actionRequest.controlTransactionHash || '',
            actualHash: hashTransactionSnapshot(createTransactionSnapshot(actionRequest)),
        };
    }

    // 3. Verify approved evidence exists
    if (!approval.approvedPayload || !approval.payloadHash) {
        return {
            allowed: false,
            status: 'BLOCKED',
            reason: 'Approved snapshot or hash is missing',
            expectedHash: '',
            actualHash: ''
        };
    }

    // 4. Retrieve current transaction
    const authorizationAgent = await SELECT.one
        .from(Agents)
        .where({ ID: actionRequest.agent_ID });
    if (!authorizationAgent || authorizationAgent.status !== 'ACTIVE') {
        return req.reject(403, 'Agent is suspended or inactive; execution authorization is blocked');
    }

    // 5. Recalculate current transaction hash
    const currentSnapshot = createTransactionSnapshot(actionRequest);
    const actualHash = hashTransactionSnapshot(currentSnapshot);

    // 6. Validate approved evidence
    const evidenceHash = hashTransactionSnapshot(approval.approvedPayload);

    if (
        evidenceHash !== approval.payloadHash ||
        actualHash !== approval.payloadHash
    ) {
        await UPDATE(ApprovalRequests)
            .set({
                status: 'INTEGRITY_FAILED',
                comments: `${approval.comments || ''}\nEXECUTION BLOCKED: Integrity verification failed`
            })
            .where({
                ID: approvalID,
                status: 'APPROVED'
            });

        return {
            allowed: false,
            status: 'INTEGRITY_FAILED',
            reason: 'Execution blocked: transaction integrity verification failed',
            expectedHash: approval.payloadHash,
            actualHash
        };
    }

    // 7. Find an existing manager authorization
    let authorization = await SELECT.one
        .from(ExecutionAuthorizations)
        .where({
            request_ID: approval.request_ID,
            authorizationType: 'MANAGER_APPROVED'
        })
        .orderBy({ authorizedAt: 'desc' });

    if (authorization) {
        if (authorization.createdBy !== authenticatedUser.id) {
            return req.reject(403, 'This execution authorization is assigned to another issuer');
        }

        const storedHash = authorization.approvedPayload
            ? hashTransactionSnapshot(authorization.approvedPayload)
            : '';

        if (
            authorization.status !== 'AUTHORIZED' ||
            !authorization.approvedPayload ||
            storedHash !== authorization.payloadHash ||
            authorization.payloadHash !== approval.payloadHash ||
            authorization.payloadHash !== actualHash
        ) {
            return {
                allowed: false,
                status: 'INTEGRITY_FAILED',
                reason: 'Existing manager authorization failed integrity verification',
                expectedHash: authorization.payloadHash || '',
                actualHash
            };
        }

    } else {

        // 8. Create manager-approved authorization
        const authorizationID = cds.utils.uuid();

        await INSERT.into(ExecutionAuthorizations).entries({
            ID: authorizationID,
            request_ID: approval.request_ID,
            createdBy: authenticatedUser.id,
            authorizationType: 'MANAGER_APPROVED',
            status: 'AUTHORIZED',
            approvedPayload: approval.approvedPayload,
            payloadHash: approval.payloadHash,
            authorizedAt: new Date(),
            authorizationReason:
                `Manager approval verified: ${approvalID}`,
            receiptJTI: null
        });

        authorization = await SELECT.one
            .from(ExecutionAuthorizations)
            .where({ ID: authorizationID });

        if (
            !authorization ||
            authorization.status !== 'AUTHORIZED' ||
            authorization.payloadHash !== approval.payloadHash ||
            hashTransactionSnapshot(authorization.approvedPayload) !== approval.payloadHash
        ) {
            return req.reject(
                409,
                'Manager-approved authorization persistence verification failed'
            );
        }
    }

    // 9. Reject an authorization that already has a bound receipt
    if (authorization.receiptJTI) {
        return req.reject(409, 'Manager-approved authorization already has a bound receipt; no additional receipt was issued.');
    }

    // 10. Issue a short-lived signed receipt
    const receipt = await issueAuthorizationReceipt({
        requestID: approval.request_ID,
        transactionHash: approval.payloadHash,
        actionType: actionRequest.actionType,
        authorizationType: 'MANAGER_APPROVED'
    });

    // 10. Extract signed receipt claims
    const receiptClaims = JSON.parse(
        Buffer.from(receipt.split('.')[1], 'base64url').toString('utf8')
    );

    const receiptJTI = receiptClaims.jti;
    const receiptExpiresAt = new Date(receiptClaims.exp * 1000);

    if (
        !receiptJTI ||
        !Number.isFinite(receiptClaims.exp) ||
        receiptJTI.length !== 36
    ) {
        return req.reject(500, 'Generated authorization receipt claims are invalid');
    }

    // 11. Bind the receipt JTI only if no receipt is already bound
    const affected = await UPDATE(ExecutionAuthorizations)
        .set({ receiptJTI })
        .where({
            ID: authorization.ID,
            status: 'AUTHORIZED',
            authorizationType: 'MANAGER_APPROVED',
            receiptJTI: null
        });

    if (affected !== 1) {
        return req.reject(409, 'Manager-approved receipt binding conflict; no existing receipt binding was overwritten.');
    }

    // 12. Verify persisted receipt binding
    const savedAuthorization = await SELECT.one
        .from(ExecutionAuthorizations)
        .where({ ID: authorization.ID });

    if (
        !savedAuthorization ||
        savedAuthorization.receiptJTI !== receiptJTI ||
        savedAuthorization.payloadHash !== actualHash ||
        savedAuthorization.status !== 'AUTHORIZED' ||
        savedAuthorization.authorizationType !== 'MANAGER_APPROVED'
    ) {
        return req.reject(
            409,
            'Authorization receipt binding verification failed'
        );
    }

    // 13. Return signed authorization receipt
    return {
        allowed: true,
        status: 'AUTHORIZED',
        reason: 'Manager approval, transaction integrity and signed receipt verified',
        expectedHash: approval.payloadHash,
        actualHash,
        authorizationID: authorization.ID,
        authorizationType: 'MANAGER_APPROVED',
        receipt,
        receiptJTI,
        receiptExpiresAt
    };

});


this.on('authorizeRequestExecution', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, "Authentication required");
    }
    if (!userHasRole(authenticatedUser, 'ExecutionIssuer')) {
        return req.reject(403, "ExecutionIssuer role required");
    }


    const { requestID } = req.data;

    // 1. Retrieve transaction
    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: requestID });

    if (!actionRequest) {
        return req.reject(404, 'Action request not found');
    }
    if (actionRequest.assignedExecutionIssuer !== authenticatedUser.id) {
        return req.reject(403, 'Action request is assigned to another execution issuer');
    }

    // 2. Verify policy decision
    if (actionRequest.evaluationDecision !== 'ALLOW') {
        return {
            allowed: false,
            status: 'BLOCKED',
            reason: 'Automatic authorization requires policy ALLOW',
            expectedHash: '',
            actualHash: ''
        };
    }

    // 3. Retrieve latest risk assessment
    const riskAssessment = await SELECT.one
        .from(RiskAssessments)
        .where({ request_ID: requestID })
        .orderBy({ assessedAt: 'desc' });

    if (!riskAssessment) {
        return req.reject(400, 'Risk assessment is required');
    }

    // 4. Verify risk assessment freshness
    const currentTransactionHash = hashTransactionSnapshot(
        createTransactionSnapshot(actionRequest)
    );

    if (
        !riskAssessment.transactionHash ||
        riskAssessment.transactionHash !== currentTransactionHash
    ) {
        return {
            allowed: false,
            status: 'STALE_RISK_ASSESSMENT',
            reason: 'Execution blocked: transaction changed after risk assessment. Re-evaluate risk before authorization.',
            expectedHash: riskAssessment.transactionHash || '',
            actualHash: currentTransactionHash
        };
    }

    // 5. Verify persisted combined control evidence
    if (
        !actionRequest.controlDecision ||
        !actionRequest.controlReason ||
        !actionRequest.controlledAt ||
        !actionRequest.controlTransactionHash ||
        !actionRequest.controlRiskAssessment_ID
    ) {
        return {
            allowed: false,
            status: 'CONTROL_DECISION_MISSING',
            reason: 'Execution blocked: persisted combined control evidence is incomplete. Run evaluateControl again.',
            expectedHash: '',
            actualHash: currentTransactionHash
        };
    }

    if (actionRequest.controlDecision !== 'ALLOW') {
        return {
            allowed: false,
            status: 'CONTROL_BLOCKED',
            reason: `Execution blocked by combined control decision: ${actionRequest.controlDecision}`,
            expectedHash: actionRequest.controlTransactionHash,
            actualHash: currentTransactionHash
        };
    }

    if (
        actionRequest.controlTransactionHash !== currentTransactionHash
    ) {
        return {
            allowed: false,
            status: 'STALE_CONTROL_DECISION',
            reason: 'Execution blocked: transaction changed after combined control evaluation.',
            expectedHash: actionRequest.controlTransactionHash,
            actualHash: currentTransactionHash
        };
    }

    if (
        actionRequest.controlRiskAssessment_ID !== riskAssessment.ID
    ) {
        return {
            allowed: false,
            status: 'STALE_CONTROL_DECISION',
            reason: 'Execution blocked: combined control decision references an outdated risk assessment.',
            expectedHash: actionRequest.controlRiskAssessment_ID,
            actualHash: riskAssessment.ID
        };
    }

    // 6. Automatic authorization is restricted to LOW and MEDIUM risk
    if (!['LOW', 'MEDIUM'].includes(riskAssessment.riskLevel)) {
        return {
            allowed: false,
            status: 'BLOCKED',
            reason: 'Automatic authorization is restricted to LOW and MEDIUM risk',
            expectedHash: '',
            actualHash: ''
        };
    }

    // 7. Check for an existing authorization (idempotency)
    const existingAuthorization = await SELECT.one
        .from(ExecutionAuthorizations)
        .where({
            request_ID: requestID,
            authorizationType: 'AUTOMATIC'
        })
        .orderBy({ authorizedAt: 'desc' });

    if (existingAuthorization) {
        if (existingAuthorization.createdBy !== authenticatedUser.id) {
            return req.reject(403, 'This execution authorization is assigned to another issuer');
        }

        const storedSnapshotHash = existingAuthorization.approvedPayload
            ? hashTransactionSnapshot(existingAuthorization.approvedPayload)
            : '';

        if (
            existingAuthorization.status !== 'AUTHORIZED' ||
            !existingAuthorization.approvedPayload ||
            existingAuthorization.payloadHash !== storedSnapshotHash ||
            existingAuthorization.payloadHash !== currentTransactionHash
        ) {
            return {
                allowed: false,
                status: 'INTEGRITY_FAILED',
                reason: 'Existing automatic authorization detected, but transaction integrity verification failed',
                expectedHash: existingAuthorization.payloadHash || '',
                actualHash: currentTransactionHash
            };
        }

        const receiptDetails = await issueAndBindAuthorizationReceipt({
            authorization: existingAuthorization,
            requestID,
            transactionHash: existingAuthorization.payloadHash,
            actionType: actionRequest.actionType,
            authorizationType: 'AUTOMATIC'
        });

        if (!receiptDetails.bound) {
            return req.reject(409, 'Existing authorization receipt cannot be rebound: ' + receiptDetails.reason);
        }

        return {
            allowed: true,
            status: 'AUTHORIZED',
            reason: 'Existing automatic authorization verified; duplicate authorization prevented',
            expectedHash: existingAuthorization.payloadHash,
            actualHash: currentTransactionHash,
            receipt: receiptDetails.receipt,
            receiptJTI: receiptDetails.receiptJTI,
            receiptExpiresAt: receiptDetails.receiptExpiresAt
        };
    }

    // 8. Check for an existing manager approval
    const approval = await SELECT.one
        .from(ApprovalRequests)
        .where({ request_ID: requestID });

    if (approval) {
        return {
            allowed: false,
            status: 'BLOCKED',
            reason: 'Manager approval record exists; automatic authorization is not permitted',
            expectedHash: '',
            actualHash: ''
        };
    }

    // 9. Prepare transaction snapshot and hash
    const approvedPayload = createTransactionSnapshot(actionRequest);
    const payloadHash = hashTransactionSnapshot(approvedPayload);

    // 10. Re-read transaction immediately before claiming
    const currentRequest = await SELECT.one
        .from(Requests)
        .where({ ID: requestID });

    if (!currentRequest) {
        return req.reject(404, 'Action request not found');
    }

    const actualHash = hashTransactionSnapshot(
        createTransactionSnapshot(currentRequest)
    );

    if (actualHash !== payloadHash) {
        return {
            allowed: false,
            status: 'INTEGRITY_FAILED',
            reason: 'Transaction changed before automatic authorization could be claimed',
            expectedHash: payloadHash,
            actualHash
        };
    }

    // 11. Acquire unique database claim
    const claimID = cds.utils.uuid();

    try {

        await INSERT.into(AutomaticAuthorizationClaims).entries({
            ID: claimID,
            request_ID: requestID,
            claimedAt: new Date(),
            claimStatus: 'CLAIMED'
        });

    } catch (error) {

        // The unique request_ID index may reject a competing claim.
        // Check whether another transaction already acquired it.
        const existingClaim = await SELECT.one
            .from(AutomaticAuthorizationClaims)
            .where({ request_ID: requestID });

        if (!existingClaim) {
            throw error;
        }

        // If an authorization exists, verify and reuse it.
        const competingAuthorization = await SELECT.one
            .from(ExecutionAuthorizations)
            .where({
                request_ID: requestID,
                authorizationType: 'AUTOMATIC'
            })
            .orderBy({ authorizedAt: 'desc' });

        if (
            competingAuthorization &&
            competingAuthorization.status === 'AUTHORIZED' &&
            competingAuthorization.approvedPayload &&
            competingAuthorization.payloadHash ===
                hashTransactionSnapshot(competingAuthorization.approvedPayload) &&
            competingAuthorization.payloadHash === currentTransactionHash
        ) {
            return req.reject(409, 'A concurrent automatic authorization already completed for this request; no additional receipt was issued.');
        }

        return {
            allowed: false,
            status: 'CLAIM_ALREADY_EXISTS',
            reason: 'Another authorization claim exists for this request. No duplicate authorization was created.',
            expectedHash: '',
            actualHash: currentTransactionHash
        };
    }

    // 12. Create automatic authorization inside the same transaction
    const authorizationID = cds.utils.uuid();

    await INSERT.into(ExecutionAuthorizations).entries({
        ID: authorizationID,
        request_ID: requestID,
        createdBy: authenticatedUser.id,
        authorizationType: 'AUTOMATIC',
        status: 'AUTHORIZED',
        approvedPayload,
        payloadHash,
        authorizedAt: new Date(),
        authorizationReason:
            'Policy ALLOW and LOW/MEDIUM risk verified; unique claim acquired'
    });

    // 13. Mark claim completed
    await UPDATE(AutomaticAuthorizationClaims)
        .set({
            claimStatus: 'COMPLETED'
        })
        .where({
            ID: claimID,
            request_ID: requestID,
            claimStatus: 'CLAIMED'
        });

    // 14. Verify authorization evidence
    const savedAuthorization = await SELECT.one
        .from(ExecutionAuthorizations)
        .where({ ID: authorizationID });

    const savedClaim = await SELECT.one
        .from(AutomaticAuthorizationClaims)
        .where({ ID: claimID });

    if (
        !savedAuthorization ||
        savedAuthorization.status !== 'AUTHORIZED' ||
        savedAuthorization.payloadHash !== payloadHash ||
        !savedAuthorization.approvedPayload ||
        hashTransactionSnapshot(savedAuthorization.approvedPayload) !== payloadHash ||
        !savedClaim ||
        savedClaim.claimStatus !== 'COMPLETED'
    ) {
        return req.reject(
            409,
            'Automatic authorization or unique claim verification failed'
        );
    }

    // 15. Issue and bind signed receipt, then return verified authorization
    const receiptDetails = await issueAndBindAuthorizationReceipt({
        authorization: savedAuthorization,
        requestID,
        transactionHash: payloadHash,
        actionType: actionRequest.actionType,
        authorizationType: 'AUTOMATIC'
    });

    if (!receiptDetails.bound) {
        return req.reject(409, 'Automatic authorization receipt could not be bound: ' + receiptDetails.reason);
    }

    return {
        allowed: true,
        status: 'AUTHORIZED',
        reason: 'Automatic authorization completed with unique database claim, transaction integrity verification, and signed receipt binding',
        expectedHash: payloadHash,
        actualHash,
        receipt: receiptDetails.receipt,
        receiptJTI: receiptDetails.receiptJTI,
        receiptExpiresAt: receiptDetails.receiptExpiresAt
    };

});

this.on('suspendAgent', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    if (typeof authenticatedUser.is !== 'function' || !authenticatedUser.is('Administrator')) {
        return req.reject(403, 'Administrator role required');
    }

    const { agentID, reason } = req.data;
    if (!agentID) return req.reject(400, 'Agent ID is required');
    if (!reason || !String(reason).trim()) return req.reject(400, 'Suspension reason is required');

    const agent = await SELECT.one.from(Agents).where({ ID: agentID });
    if (!agent) return req.reject(404, 'Agent not found');
    if (agent.status === 'SUSPENDED') {
        return req.reject(409, 'Agent is already suspended');
    }

    await UPDATE(Agents)
        .set({ status: 'SUSPENDED' })
        .where({ ID: agentID });
    await UPDATE(Permissions)
        .set({ status: 'REVOKED' })
        .where({ agent_ID: agentID, status: 'ACTIVE' });
    const agentRequests = await SELECT.from(Requests)
        .where({ agent_ID: agentID });
    if (agentRequests.length > 0) {
        const requestIDs = agentRequests.map(request => request.ID);
        await UPDATE(ApprovalRequests)
            .set({
                status: 'CANCELLED',
                decision: 'REJECTED',
                comments: `Cancelled because agent ${agentID} was suspended`,
                decidedAt: new Date()
            })
            .where({ request_ID: { in: requestIDs }, status: 'PENDING' });
    }

    const suspensionID = cds.utils.uuid();
    const suspendedAt = new Date();
    await INSERT.into(AgentSuspensions).entries({
        ID: suspensionID,
        agent_ID: agentID,
        status: 'SUSPENDED',
        reason: String(reason).trim(),
        suspendedAt,
        suspendedBy: authenticatedUser.id
    });

    const saved = await SELECT.one
        .from(AgentSuspensions)
        .where({ ID: suspensionID });

    if (!saved || saved.status !== 'SUSPENDED' || saved.suspendedBy !== authenticatedUser.id) {
        return req.reject(409, 'Suspension evidence could not be persisted');
    }

    return {
        agentID,
        status: 'SUSPENDED',
        reason: saved.reason,
        suspendedAt
    };
});

this.on('reactivateAgent', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    if (typeof authenticatedUser.is !== 'function' || !authenticatedUser.is('Administrator')) {
        return req.reject(403, 'Administrator role required');
    }

    const { agentID, reason } = req.data;
    if (!agentID) return req.reject(400, 'Agent ID is required');
    if (!reason || !String(reason).trim()) return req.reject(400, 'Reactivation reason is required');

    const agent = await SELECT.one.from(Agents).where({ ID: agentID });
    if (!agent) return req.reject(404, 'Agent not found');
    if (agent.status !== 'SUSPENDED') {
        return req.reject(409, 'Agent is not suspended');
    }

    await UPDATE(Agents)
        .set({ status: 'ACTIVE' })
        .where({ ID: agentID });
    await UPDATE(Permissions)
        .set({ status: 'ACTIVE' })
        .where({ agent_ID: agentID, status: 'REVOKED' });

    const reactivatedAt = new Date();
    const currentSuspension = await SELECT.one
        .from(AgentSuspensions)
        .where({ agent_ID: agentID, status: 'SUSPENDED' })
        .orderBy({ suspendedAt: 'desc' });
    if (currentSuspension) {
        await UPDATE(AgentSuspensions)
            .set({
                status: 'REACTIVATED',
                reactivatedAt,
                reactivatedBy: authenticatedUser.id,
                reason: `${currentSuspension.reason}\nREACTIVATION: ${String(reason).trim()}`
            })
            .where({ ID: currentSuspension.ID });
    }

    return {
        agentID,
        status: 'ACTIVE',
        reason: String(reason).trim(),
        suspendedAt: reactivatedAt
    };
});

this.on('getAIProposalProviderStatus', () => getAIProposalConfigurationStatus());

this.on('generateAIProposal', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    if (req.data.dataTransferConfirmed !== true) {
        return req.reject(400, 'Confirm that the description may be sent to SAP AI Core');
    }

    const agentID = req.data.agentID;
    const agent = await SELECT.one
        .from(Agents)
        .where({ ID: agentID });
    if (!agent || agent.status !== 'ACTIVE') {
        return req.reject(400, 'Select an active registered agent before generating a proposal');
    }

    try {
        return await generateAIProposalDraft({
            description: req.data.description,
            agentID,
            requesterID: authenticatedUser.id
        });
    } catch (error) {
        if (error instanceof AIProposalServiceError) {
            return req.reject(error.status, error.message);
        }
        throw error;
    }
});

this.on('submitAIProposal', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    let proposal;
    try {
        proposal = parseAIProposal(req.data.proposal);
    } catch (error) {
        return {
            accepted: false,
            requestID: '',
            agentID: '',
            actionType: '',
            reason: error.message
        };
    }

    if (proposal.requesterID !== authenticatedUser.id) {
        return {
            accepted: false,
            requestID: proposal.requestID,
            agentID: proposal.agentID,
            actionType: proposal.actionType,
            reason: 'Requester identity does not match the authenticated user'
        };
    }

    const existingRequest = await SELECT.one
        .from(Requests)
        .where({ ID: proposal.requestID });
    if (existingRequest) {
        return {
            accepted: false,
            requestID: proposal.requestID,
            agentID: proposal.agentID,
            actionType: proposal.actionType,
            reason: 'Proposal request ID has already been used'
        };
    }

    const agent = await SELECT.one
        .from(Agents)
        .where({ ID: proposal.agentID });
    if (!agent) {
        return {
            accepted: false,
            requestID: proposal.requestID,
            agentID: proposal.agentID,
            actionType: proposal.actionType,
            reason: 'Agent is not registered'
        };
    }
    if (agent.status !== 'ACTIVE') {
        return {
            accepted: false,
            requestID: proposal.requestID,
            agentID: proposal.agentID,
            actionType: proposal.actionType,
            reason: 'Agent is suspended or inactive'
        };
    }

    await INSERT.into(Requests).entries({
        ID: proposal.requestID,
        requestedBy: proposal.requesterID,
        agent_ID: proposal.agentID,
        actionType: proposal.actionType,
        payload: proposal.payload,
        amount: proposal.amount,
        currency: proposal.currency,
        status: 'SUBMITTED'
    });

    const saved = await SELECT.one
        .from(Requests)
        .where({ ID: proposal.requestID });
    if (!saved) {
        return req.reject(409, 'AI proposal request could not be persisted');
    }

    return {
        accepted: true,
        requestID: proposal.requestID,
        agentID: proposal.agentID,
        actionType: proposal.actionType,
        reason: 'Schema-valid AI proposal received; execution_authorized remains false'
    };
});

this.on('executeAtSAP', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    if (!userHasRole(authenticatedUser, 'ExecutionIssuer')) {
        return req.reject(403, 'ExecutionIssuer role required');
    }

    const { requestID, receipt } = req.data;
    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: requestID });

    if (!actionRequest) {
        return req.reject(404, 'Action request not found');
    }
    if (actionRequest.assignedExecutionIssuer !== authenticatedUser.id) {
        return req.reject(403, 'Action request is assigned to another execution issuer');
    }

    const executionAgent = await SELECT.one
        .from(Agents)
        .where({ ID: actionRequest.agent_ID });
    if (!executionAgent || executionAgent.status !== 'ACTIVE') {
        return req.reject(403, 'Agent is suspended or inactive; execution is blocked');
    }

    let claims;
    try {
        claims = await verifyAuthorizationReceipt(receipt);
    } catch {
        return req.reject(400, 'Authorization receipt is invalid or expired');
    }

    const transactionHash = hashTransactionSnapshot(
        createTransactionSnapshot(actionRequest)
    );
    if (
        claims.requestID !== requestID ||
        claims.actionType !== actionRequest.actionType ||
        claims.transactionHash !== transactionHash
    ) {
        return req.reject(409, 'Receipt does not bind to the current action request');
    }

    if (claims.authorizationType === 'MANAGER_APPROVED') {
        const controlEvidence = await validateApprovalControlEvidence(actionRequest);
        if (!controlEvidence.valid) {
            return req.reject(403, `Manager-approved execution blocked: ${controlEvidence.reason}`);
        }
    }

    const authorization = await SELECT.one
        .from(ExecutionAuthorizations)
        .where({
            request_ID: requestID,
            receiptJTI: claims.jti,
            status: 'AUTHORIZED'
        });

    if (
        !authorization ||
        authorization.authorizationType !== claims.authorizationType ||
        authorization.payloadHash !== transactionHash ||
        !authorization.approvedPayload ||
        hashTransactionSnapshot(authorization.approvedPayload) !== transactionHash
    ) {
        return req.reject(403, 'No matching persisted execution authorization exists');
    }
    if (authorization.createdBy !== authenticatedUser.id) {
        return req.reject(403, 'This execution authorization is assigned to another issuer');
    }

    if (claims.authorizationType === 'MANAGER_APPROVED') {
        const approval = await SELECT.one
            .from(ApprovalRequests)
            .where({
                request_ID: requestID,
                status: 'APPROVED',
                payloadHash: transactionHash
            });

        if (
            !approval ||
            !approval.approvedPayload ||
            hashTransactionSnapshot(approval.approvedPayload) !== transactionHash
        ) {
            return req.reject(403, 'Matching manager approval evidence is unavailable');
        }
    } else if (actionRequest.controlDecision !== 'ALLOW') {
        return req.reject(403, 'Automatic execution requires a current ALLOW control decision');
    }

    const alreadyConsumed = await SELECT.one
        .from(ReceiptConsumptions)
        .where({ jti: claims.jti });
    let inboxEntry = await SELECT.one
        .from(AuthorizationReceiptInbox)
        .where({ jti: claims.jti });

    if (!alreadyConsumed) {
        if (
            inboxEntry &&
            (inboxEntry.request_ID !== requestID ||
                (inboxEntry.receipt && inboxEntry.receipt !== receipt))
        ) {
            return req.reject(409, 'Receipt JTI is already bound to another inbox entry');
        }
        if (inboxEntry && inboxEntry.status === 'EXPIRED') {
            return req.reject(409, 'Expired receipt cannot be returned to the consumer inbox');
        }
        if (inboxEntry && inboxEntry.status === 'FAILED') {
            await UPDATE(AuthorizationReceiptInbox)
                .set({
                    receipt,
                    status: 'STAGED',
                    sourceIssuer: authenticatedUser.id,
                    expiresAt: new Date(claims.expiresAt * 1000),
                    failureReason: null
                })
                .where({ ID: inboxEntry.ID, status: 'FAILED' });
        } else if (!inboxEntry) {
            const inboxID = cds.utils.uuid();
            try {
                await INSERT.into(AuthorizationReceiptInbox).entries({
                    ID: inboxID,
                    request_ID: requestID,
                    jti: claims.jti,
                    receipt,
                    status: 'STAGED',
                    sourceIssuer: authenticatedUser.id,
                    expiresAt: new Date(claims.expiresAt * 1000)
                });
            } catch (error) {
                inboxEntry = await SELECT.one
                    .from(AuthorizationReceiptInbox)
                    .where({ jti: claims.jti });
                if (!inboxEntry) {
                    throw error;
                }
                if (
                    inboxEntry.request_ID !== requestID ||
                    (inboxEntry.receipt && inboxEntry.receipt !== receipt)
                ) {
                    return req.reject(409, 'Receipt JTI is already bound to another inbox entry');
                }
            }
        }
    }

    const executionResult = await executeAuthorizedTransaction({
        receipt,
        transaction: actionRequest
    });
    const simulatedSuccessfully =
        executionResult.accepted === true ||
        executionResult.status === 'REPLAY_DETECTED';

    if (!alreadyConsumed && inboxEntry?.status !== 'CONSUMED') {
        const consumption = await SELECT.one
            .from(ReceiptConsumptions)
            .where({ jti: claims.jti });

        if (consumption) {
            await UPDATE(AuthorizationReceiptInbox)
                .set({
                    receipt: null,
                    status: 'CONSUMED',
                    consumedAt: consumption.consumedAt,
                    consumedBy: consumption.createdBy
                })
                .where({ jti: claims.jti, status: 'STAGED' });
        } else if (simulatedSuccessfully) {
            await UPDATE(AuthorizationReceiptInbox)
                .set({
                    status: 'PENDING',
                    receivedAt: new Date(),
                    executionID: executionResult.executionID || null,
                    failureReason: null
                })
                .where({ jti: claims.jti, status: 'STAGED' });
        } else {
            await UPDATE(AuthorizationReceiptInbox)
                .set({
                    receipt: null,
                    status: 'FAILED',
                    failureReason: executionResult.reason || 'Simulator rejected execution'
                })
                .where({ jti: claims.jti, status: 'STAGED' });
        }

        const savedInboxEntry = await SELECT.one
            .from(AuthorizationReceiptInbox)
            .where({ jti: claims.jti });
        if (
            simulatedSuccessfully &&
            (!savedInboxEntry ||
                !['PENDING', 'CONSUMED'].includes(savedInboxEntry.status))
        ) {
            return req.reject(409, 'Simulator succeeded but receipt handoff could not be verified');
        }
    }

        let auditCheckpoint;
        if (simulatedSuccessfully) {
            try {
                auditCheckpoint = await recordAuditCheckpoint({
                    eventType: 'SIMULATOR_EXECUTED',
                    requestID,
                    transactionHash,
                    status: 'SIMULATED',
                    deduplicationKey: claims.jti
                });
            } catch (error) {
                return req.reject(
                    500,
                    `Simulator completed but signed audit checkpoint creation failed: ${error.message}`
                );
            }
        }

        return {
            ...executionResult,
            ...(auditCheckpoint
                ? {
                    auditCheckpointID: auditCheckpoint.checkpointID,
                    auditSequenceNumber: auditCheckpoint.sequenceNumber
                }
                : {})
        };
});

this.on('getReceiptConsumerQueue', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, 'Authentication required');
    }
    if (!userHasRole(authenticatedUser, 'ReceiptConsumer')) {
        return req.reject(403, 'ReceiptConsumer role required');
    }

    const inboxEntries = await SELECT.from(AuthorizationReceiptInbox)
        .where({ status: 'PENDING' })
        .orderBy({ receivedAt: 'desc' });
    const queue = [];
    const now = Date.now();

    for (const entry of inboxEntries) {
        const consumed = await SELECT.one
            .from(ReceiptConsumptions)
            .where({ jti: entry.jti });
        if (consumed) {
            if (entry.status === 'PENDING') {
                await UPDATE(AuthorizationReceiptInbox)
                    .set({
                        receipt: null,
                        status: 'CONSUMED',
                        consumedAt: consumed.consumedAt,
                        consumedBy: consumed.createdBy
                    })
                    .where({ ID: entry.ID, status: 'PENDING' });
            }
            continue;
        }

        const expiresAt = new Date(entry.expiresAt);
        if (expiresAt.getTime() <= now) {
            await UPDATE(AuthorizationReceiptInbox)
                .set({
                    receipt: null,
                    status: 'EXPIRED',
                    failureReason: 'Authorization receipt expired before consumption'
                })
                .where({ ID: entry.ID, status: 'PENDING' });
            continue;
        }

        let claims;
        try {
            claims = await verifyAuthorizationReceipt(entry.receipt);
        } catch (error) {
            return req.reject(500, `Stored receipt verification failed: ${error.message}`);
        }
        if (
            claims.jti !== entry.jti ||
            claims.requestID !== entry.request_ID ||
            claims.expiresAt !== Math.floor(expiresAt.getTime() / 1000)
        ) {
            return req.reject(500, 'Stored receipt does not match its inbox metadata');
        }

        queue.push({
            inboxID: entry.ID,
            requestID: entry.request_ID,
            status: entry.status,
            sourceIssuer: entry.sourceIssuer,
            receivedAt: entry.receivedAt,
            expiresAt: entry.expiresAt,
            actionType: claims.actionType,
            authorizationType: claims.authorizationType,
            canConsume: true,
            reason: '',
            receipt: entry.receipt
        });
    }

    return JSON.stringify(queue);
});

this.on('consumeAuthorizationReceipt', async (req) => {
    const authenticatedUser = req.user;
    if (!authenticatedUser || !authenticatedUser.id) {
        return req.reject(401, "Authentication required");
    }
    if (!userHasRole(authenticatedUser, 'ReceiptConsumer')) {
        return req.reject(403, "ReceiptConsumer role required");
    }


    const { receipt } = req.data;

    // 1. Verify the signed JWT and its registered claims
    let verifiedReceipt;

    try {
        verifiedReceipt = await verifyAuthorizationReceipt(receipt);
    } catch (error) {
        return {
            consumed: false,
            status: 'INVALID_RECEIPT',
            reason: `Receipt verification failed: ${error.message}`,
            requestID: '',
            transactionHash: '',
            jti: ''
        };
    }

    const {
        requestID,
        transactionHash,
        actionType,
        authorizationType,
        jti,
        expiresAt
    } = verifiedReceipt;

    // 2. Accept only supported authorization types
if (!['AUTOMATIC', 'MANAGER_APPROVED'].includes(authorizationType)) {
    return {
        consumed: false,
        status: 'UNSUPPORTED_AUTHORIZATION_TYPE',
        reason: 'Unsupported authorization type.',
        requestID,
        transactionHash,
        jti
    };
}

    // 3. Check receipt expiry claim
    if (!Number.isFinite(expiresAt) ||
        expiresAt <= Math.floor(Date.now() / 1000)) {
        return {
            consumed: false,
            status: 'RECEIPT_EXPIRED',
            reason: 'Authorization receipt has expired.',
            requestID,
            transactionHash,
            jti
        };
    }

    // 4. Retrieve the current business request
    const actionRequest = await SELECT.one
        .from(Requests)
        .where({ ID: requestID });

    if (!actionRequest) {
        return {
            consumed: false,
            status: 'REQUEST_NOT_FOUND',
            reason: 'The receipt references an unknown business request.',
            requestID,
            transactionHash,
            jti
        };
    }

    const consumptionAgent = await SELECT.one
        .from(Agents)
        .where({ ID: actionRequest.agent_ID });
    if (!consumptionAgent || consumptionAgent.status !== 'ACTIVE') {
        return {
            consumed: false,
            status: 'AGENT_SUSPENDED',
            reason: 'The agent is suspended or inactive; receipt consumption is blocked.',
            requestID,
            transactionHash,
            jti
        };
    }

    // 5. Recalculate the current transaction hash
    const currentHash = hashTransactionSnapshot(
        createTransactionSnapshot(actionRequest)
    );

    if (currentHash !== transactionHash) {
        return {
            consumed: false,
            status: 'TRANSACTION_HASH_MISMATCH',
            reason: 'The current transaction does not match the signed receipt.',
            requestID,
            transactionHash,
            jti
        };
    }

    // 6. Verify action type
    if (actionRequest.actionType !== actionType) {
        return {
            consumed: false,
            status: 'ACTION_TYPE_MISMATCH',
            reason: 'Receipt action type does not match the current request.',
            requestID,
            transactionHash,
            jti
        };
    }

    
// 7. Retrieve the matching persisted execution authorization
const authorization = await SELECT.one
    .from(ExecutionAuthorizations)
    .where({
        request_ID: requestID,
        authorizationType,
        status: 'AUTHORIZED'
    })
    .orderBy({ authorizedAt: 'desc' });

if (
    !authorization ||
    !authorization.approvedPayload ||
    authorization.payloadHash !== transactionHash ||
    hashTransactionSnapshot(authorization.approvedPayload) !== transactionHash
) {
    return {
        consumed: false,
        status: 'AUTHORIZATION_NOT_VALID',
        reason: 'No matching valid execution authorization exists.',
        requestID,
        transactionHash,
        jti
    };
}

    // 8. Verify receipt JTI binding for every authorization type.
    if (!authorization.receiptJTI || authorization.receiptJTI !== jti) {
        return {
            consumed: false,
            status: 'RECEIPT_JTI_MISMATCH',
            reason: 'Receipt JTI does not match the persisted execution authorization.',
            requestID,
            transactionHash,
            jti
        };
    }

    // 8. Additional manager-approved receipt validation
if (authorizationType === 'MANAGER_APPROVED') {



    // The manager approval must still be valid
    const managerApproval = await SELECT.one
        .from(ApprovalRequests)
        .where({
            request_ID: requestID,
            status: 'APPROVED',
            payloadHash: transactionHash
        });

    if (
        !managerApproval ||
        !managerApproval.approvedPayload ||
        hashTransactionSnapshot(managerApproval.approvedPayload) !== transactionHash
    ) {
        return {
            consumed: false,
            status: 'MANAGER_APPROVAL_NOT_VALID',
            reason: 'Matching approved manager evidence could not be verified.',
            requestID,
            transactionHash,
            jti
        };
    }
}


    // 8. Check whether this JTI has already been consumed
    const existingConsumption = await SELECT.one
        .from(ReceiptConsumptions)
        .where({ jti });

    if (existingConsumption) {
        return {
            consumed: false,
            status: 'REPLAY_DETECTED',
            reason: 'This authorization receipt has already been consumed.',
            requestID,
            transactionHash,
            jti
        };
    }

    // 9. Atomically claim the unique JTI in the database
    const consumptionID = cds.utils.uuid();
    const consumedAt = new Date();

    try {
        await INSERT.into(ReceiptConsumptions).entries({
            ID: consumptionID,
            createdBy: authenticatedUser.id,
            jti,
            request_ID: requestID,
            transactionHash,
            consumedAt,
            receiptExpiresAt: new Date(expiresAt * 1000),
            consumptionStatus: 'CONSUMED'
        });
    } catch (error) {

        // The unique JTI index prevents concurrent replay.
        const competingConsumption = await SELECT.one
            .from(ReceiptConsumptions)
            .where({ jti });

        if (competingConsumption) {
            return {
                consumed: false,
                status: 'REPLAY_DETECTED',
                reason: 'Receipt consumption was already claimed by another request.',
                requestID,
                transactionHash,
                jti
            };
        }

        throw error;
    }

    // 10. Verify the persisted consumption record
    const savedConsumption = await SELECT.one
        .from(ReceiptConsumptions)
        .where({ ID: consumptionID });

    if (
        !savedConsumption ||
        savedConsumption.jti !== jti ||
        savedConsumption.request_ID !== requestID ||
        savedConsumption.transactionHash !== transactionHash ||
        savedConsumption.consumptionStatus !== 'CONSUMED'
    ) {
        return req.reject(
            409,
            'Receipt consumption persistence verification failed.'
        );
    }

    const inboxEntry = await SELECT.one
        .from(AuthorizationReceiptInbox)
        .where({ jti });
    if (inboxEntry && ['PENDING', 'STAGED'].includes(inboxEntry.status)) {
        await UPDATE(AuthorizationReceiptInbox)
            .set({
                receipt: null,
                status: 'CONSUMED',
                consumedAt,
                consumedBy: authenticatedUser.id
            })
            .where({ ID: inboxEntry.ID, status: inboxEntry.status });

        const savedInboxEntry = await SELECT.one
            .from(AuthorizationReceiptInbox)
            .where({ ID: inboxEntry.ID });
        if (savedInboxEntry?.status !== 'CONSUMED') {
            return req.reject(409, 'Receipt consumption succeeded but inbox update could not be verified');
        }
    }

    let auditCheckpoint;
    try {
        auditCheckpoint = await recordAuditCheckpoint({
            eventType: 'RECEIPT_CONSUMED',
            requestID,
            transactionHash,
            status: 'CONSUMED',
            deduplicationKey: jti,
            occurredAt: consumedAt.toISOString()
        });
    } catch (error) {
        return req.reject(
            500,
            `Receipt was consumed, but signed audit checkpoint creation failed: ${error.message}`
        );
    }

    // 11. Return successful one-time consumption
    return {
        consumed: true,
        status: 'CONSUMED',
        reason: 'Signed authorization receipt verified and consumed successfully.',
        requestID,
        transactionHash,
        jti,
        auditCheckpointID: auditCheckpoint.checkpointID,
        auditSequenceNumber: auditCheckpoint.sequenceNumber
    };
});


        this.on('provisionDemoAgent', async (req) => {
            if (!userIsAdmin(req.user)) {
                return req.reject(403, 'Administrator role required');
            }

            try {
                return await provisionDemoAgent({
                    findOne: (entity, where) =>
                        cds.db.run(SELECT.one.from(entity).where(where)),
                    findMany: (entity, where) =>
                        cds.db.run(SELECT.from(entity).where(where)),
                    insert: (entity, values) =>
                        cds.db.run(INSERT.into(entity).entries(values)),
                    actor: req.user.id,
                });
            } catch (error) {
                if (error instanceof DemoAgentProvisioningError) {
                    return req.reject(409, error.message);
                }
                throw error;
            }
        });

        this.on('createDemoAgentLimitSetup', async (req) => {
            if (!userIsAdmin(req.user)) {
                return req.reject(403, 'Administrator role required');
            }

            try {
                return await createDemoAgentLimitSetup({
                    data: req.data,
                    insert: (entity, values) =>
                        cds.db.run(INSERT.into(entity).entries(values)),
                    actor: req.user.id,
                    uuid: () => cds.utils.uuid(),
                });
            } catch (error) {
                if (error instanceof DemoAgentLimitSetupError) {
                    return req.reject(error.status, error.message);
                }
                throw error;
            }
        });

        this.on('provisionDemoAgentLimitSetup', async (req) => {
            if (!userIsAdmin(req.user)) {
                return req.reject(403, 'Administrator role required');
            }

            try {
                return await provisionDemoAgentLimitSetup({
                    setupID: req.data.setupID,
                    findOne: (entity, where) =>
                        cds.db.run(SELECT.one.from(entity).where(where)),
                    insert: (entity, values) =>
                        cds.db.run(INSERT.into(entity).entries(values)),
                    update: (entity, where, values) =>
                        cds.db.run(UPDATE(entity).set(values).where(where)),
                    actor: req.user.id,
                    uuid: () => cds.utils.uuid(),
                });
            } catch (error) {
                if (error instanceof DemoAgentLimitSetupError) {
                    return req.reject(error.status, error.message);
                }
                throw error;
            }
        });

        // Read-only Security Operations Dashboard endpoint
        this.on('createVerifiedBackups', async (req) => {
            if (!userIsAdmin(req.user)) {
                return req.reject(403, 'Administrator role required');
            }
            try {
                const result = await createVerifiedBackups();
                return {
                    generatedAt: result.generatedAt,
                    overallStatus: result.overallStatus,
                    localArchive: result.localArchive || '',
                    usbArchive: result.usbArchive || '',
                    checks: JSON.stringify(result.checks)
                };
            } catch (error) {
                if (error instanceof BackupServiceError) {
                    return req.reject(error.status, error.message);
                }
                throw error;
            }
        });

        this.on('createHostedBackupExport', async (req) => {
            if (!userIsAdmin(req.user)) {
                return req.reject(403, 'Administrator role required');
            }
            try {
                return await createHostedBackupExport();
            } catch (error) {
                if (error instanceof BackupServiceError) {
                    return req.reject(error.status, error.message);
                }
                throw error;
            }
        });

        this.on('runSecurityMonitor', async (req) => {
            if (!userIsAdmin(req.user)) {
                return req.reject(403, 'Administrator role required');
            }
            return runSecurityMonitor();
        });

        this.on('getAdminOperationsOverview', async (req) => {
            if (!userIsAdmin(req.user)) {
                return req.reject(403, 'Administrator role required');
            }

            await runAdminWorkflowReminderSweep();
            const [
                requests,
                policies,
                policyEvaluations,
                riskAssessments,
                approvals,
                authorizations,
                receiptInbox,
                receiptConsumptions,
                reminders,
            ] = await Promise.all([
                cds.db.run(SELECT.from(DbActionRequest)),
                cds.db.run(SELECT.from(DbControlPolicy)),
                cds.db.run(SELECT.from(DbPolicyEvaluation)),
                cds.db.run(SELECT.from(DbRiskAssessment)),
                cds.db.run(SELECT.from(DbApprovalRequests)),
                cds.db.run(SELECT.from(DbExecutionAuthorizations)),
                cds.db.run(
                    SELECT.from(DbAuthorizationReceiptInbox).columns(
                        'ID',
                        'request_ID',
                        'jti',
                        'status',
                        'sourceIssuer',
                        'receivedAt',
                        'expiresAt',
                        'executionID',
                        'consumedAt',
                        'consumedBy',
                        'failureReason'
                    )
                ),
                cds.db.run(SELECT.from(DbReceiptConsumptions)),
                cds.db.run(
                    SELECT.from(AdminWorkflowReminder)
                        .where({ expiresAt: { '>': new Date() } })
                        .orderBy({ receivedAt: 'desc' })
                ),
            ]);
            const checkpointData = await getAuditCheckpointData();
            const executionEvents = checkpointData.history.flatMap(checkpoint =>
                checkpoint.events.map(event => ({
                    ...event,
                    checkpointID: checkpoint.checkpointID,
                    sequenceNumber: checkpoint.sequenceNumber,
                    chainStatus: checkpoint.chainStatus,
                }))
            );
            const overview = createAdminOperationsOverview({
                requests,
                policies,
                policyEvaluations,
                riskAssessments,
                approvals,
                authorizations,
                executionEvents,
                receiptInbox,
                receiptConsumptions,
                reminders,
            });
            const emailConfiguration = getAdminEmailConfiguration();
            return JSON.stringify({
                ...overview,
                executionAudit: {
                    available: checkpointData.available,
                    verificationError: checkpointData.verificationError || '',
                },
                emailDelivery: {
                    configured: emailConfiguration.configured,
                    message: emailConfiguration.configured
                        ? 'Email reminders are configured.'
                        : emailConfiguration.error,
                },
            });
        });

        this.on('getSecurityDashboard', async (req) => {
            try {
                const roles = [
                    'ApprovalManager',
                    'ExecutionIssuer',
                    'ReceiptConsumer',
                    'Requester',
                    'Administrator'
                ].filter(role =>
                    typeof req.user?.is === 'function' && req.user.is(role)
                );
                const currentUser = {
                    id: req.user?.id ?? null,
                    roles
                };

                if (!roles.includes('Administrator')) {
                    return JSON.stringify({
                        dashboard: 'CONTROLTOWER AI PERSONAL WORKSPACE',
                        generatedAt: new Date().toISOString(),
                        dataMode: 'PERSONAL',
                        currentUser,
                        report: {
                            filename: null,
                            generatedAt: null,
                            overallStatus: 'UNKNOWN',
                            passed: 0,
                            failed: 0,
                            total: 0,
                            checks: []
                        },
                        alerts: { state: null, history: [] },
                        keys: { available: false, activeKeyID: null, keys: [] },
                        checkpoints: { available: false, latest: null, history: [] },
                        backup: {
                            available: false,
                            configured: false,
                            configurationReason: 'Backup status is available to Administrators only.',
                            generatedAt: null,
                            overallStatus: 'UNAVAILABLE',
                            localArchive: null,
                            usbArchive: null,
                            checks: []
                        },
                        usbDevice: {
                            status: 'UNAVAILABLE',
                            checkedAt: new Date().toISOString(),
                            devices: []
                        },
                        sourceAvailability: {
                            securityReport: false,
                            alertState: false,
                            keyRegistry: false,
                            checkpointDirectory: false,
                            removableStorage: false
                        }
                    });
                }

                const dashboard = await getSecurityDashboard();
                dashboard.currentUser = currentUser;
                return JSON.stringify(dashboard);
            } catch (error) {
                console.error(
                    '[CONTROLTOWER DASHBOARD] Data retrieval failed:',
                    error.message
                );

                return req.reject(
                    500,
                    'Security dashboard data is temporarily unavailable.'
                );
            }
        });


        const initialized = await super.init();
        const localDemoSeed = await seedLocalDemoAgent({
            findOne: (entity, where) =>
                cds.db.run(SELECT.one.from(entity).where(where)),
            insert: (entity, entry) =>
                cds.db.run(INSERT.into(entity).entries(entry)),
            update: (entity, where, values) =>
                cds.db.run(UPDATE(entity).set(values).where(where))
        });
        if (
            process.env.NODE_ENV === 'development' &&
            !process.env.CONTROLTOWER_APPROVER_ASSIGNMENT
        ) {
            const migratedApprovals = await cds.db.run(
                UPDATE(ApprovalRequests)
                    .set({ assignedApprover: 'ROLE:ApprovalManager' })
                    .where({
                        assignedApprover: 'PROCUREMENT_MANAGER_01',
                        status: 'PENDING'
                    })
            );
            if (migratedApprovals > 0) {
                console.info(
                    `[CONTROLTOWER APPROVAL] Moved ${migratedApprovals} pending local approvals to the Approval Manager role queue.`
                );
            }
        }
        if (
            localDemoSeed.agentAdded ||
            localDemoSeed.permissionAdded ||
            localDemoSeed.permissionUpdated ||
            localDemoSeed.policyAdded ||
            localDemoSeed.policyUpdated
        ) {
            console.info(
                '[CONTROLTOWER LOCAL DEMO] Reconciled the simulator-only INR purchase agent and policy.'
            );
        }
        if (process.env.CONTROLTOWER_ADMIN_REMINDER_SCHEDULER !== 'false') {
            const reminderTimer = setInterval(() => {
                runAdminWorkflowReminderSweep().catch(error => {
                    console.error(
                        '[CONTROLTOWER ADMIN REMINDER] Scheduled reminder processing failed:',
                        error.message
                    );
                });
            }, 60 * 1000);
            if (typeof reminderTimer.unref === 'function') reminderTimer.unref();
        }
        return initialized;
    }
}

    


