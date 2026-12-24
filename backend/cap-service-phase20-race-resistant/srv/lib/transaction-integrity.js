import { createHash } from "node:crypto"; function normalizePayload(payload) { if (payload === null || payload === undefined) return null; if (typeof payload === "string") { try { return JSON.parse(payload); } catch { return payload; } } return payload; } function canonicalize(value) { if (Array.isArray(value)) return value.map(canonicalize); if (value !== null && typeof value === "object") return Object.keys(value).sort().reduce((result, key) => { result[key] = canonicalize(value[key]); return result; }, {}); return value; } export function createTransactionSnapshot(request) { const snapshot = { requestID: request.ID ?? request.requestID, requestedBy: request.requestedBy ?? null, agent_ID: request.agent_ID ?? null, actionType: request.actionType ?? null, payload: normalizePayload(request.payload), amount: request.amount == null ? null : String(request.amount), currency: request.currency ?? null }; return JSON.stringify(canonicalize(snapshot)); } export function hashTransactionSnapshot(snapshot) { return createHash("sha256").update(snapshot, "utf8").digest("hex"); } export function generateTransactionHash(request) { return hashTransactionSnapshot(createTransactionSnapshot(request)); }

function normalizeRiskDate(value) {
    if (value === null || value === undefined) return null;
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value).slice(0, 10);
}

export function createRiskContextSnapshot(agent, permissions = []) {
    const snapshot = {
        agent: agent ? {
            ID: agent.ID ?? null,
            status: agent.status ?? null,
            riskLevel: agent.riskLevel ?? null
        } : null,
        permissions: permissions.map(permission => ({
            ID: permission.ID ?? null,
            agent_ID: permission.agent_ID ?? null,
            actionType: permission.actionType ?? null,
            maxAmount: permission.maxAmount == null ? null : String(permission.maxAmount),
            currency: permission.currency ?? null,
            scope: permission.scope ?? null,
            validFrom: normalizeRiskDate(permission.validFrom),
            validTo: normalizeRiskDate(permission.validTo),
            status: permission.status ?? null
        })).sort((a, b) => String(a.ID).localeCompare(String(b.ID)))
    };
    return JSON.stringify(canonicalize(snapshot));
}

export function hashRiskContextSnapshot(snapshot) {
    return createHash("sha256").update(snapshot, "utf8").digest("hex");
}
