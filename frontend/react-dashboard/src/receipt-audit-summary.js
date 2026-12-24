export function createReceiptAuditSummary(consumption, generatedAt = new Date().toISOString()) {
  return {
    consumptionID: consumption?.ID ?? '',
    requestID: consumption?.request_ID ?? '',
    status: consumption?.consumptionStatus ?? '',
    transactionHash: consumption?.transactionHash ?? '',
    consumedBy: consumption?.createdBy ?? '',
    consumedAt: consumption?.consumedAt ?? '',
    receiptExpiresAt: consumption?.receiptExpiresAt ?? '',
    generatedAt,
  }
}
