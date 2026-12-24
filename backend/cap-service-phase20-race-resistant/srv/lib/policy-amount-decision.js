function optionalAmount(value) {
  if (value === null || value === undefined || value === '') return null
  const amount = Number(value)
  return Number.isFinite(amount) ? amount : Number.NaN
}

export function evaluatePolicyAmount({
  amount,
  minimumAmount,
  maximumAmount,
  approvalAboveAmount,
  policyVersion,
  currency,
}) {
  const transactionAmount = Number(amount)
  if (!Number.isFinite(transactionAmount) || transactionAmount <= 0) {
    return {
      decision: 'DENY',
      reason: 'Transaction amount must be a positive number.',
    }
  }

  const minimum = optionalAmount(minimumAmount)
  const maximum = optionalAmount(maximumAmount)
  const approvalThreshold = optionalAmount(approvalAboveAmount)
  if ([minimum, maximum, approvalThreshold].some(Number.isNaN)) {
    return {
      decision: 'DENY',
      reason: 'Policy amount thresholds are invalid.',
    }
  }

  if (minimum !== null && transactionAmount < minimum) {
    return {
      decision: 'DENY',
      reason: `Transaction amount is below policy minimum ${minimum}`,
    }
  }

  if (maximum !== null && transactionAmount > maximum) {
    return {
      decision: 'DENY',
      reason: `Transaction amount exceeds policy maximum ${maximum}`,
    }
  }

  if (
    approvalThreshold !== null &&
    transactionAmount > approvalThreshold
  ) {
    return {
      decision: 'APPROVAL_REQUIRED',
      reason: `Policy ${policyVersion} requires approval above ${currency} ${approvalThreshold}`,
    }
  }

  return {
    decision: 'ALLOW',
    reason: `Permission and policy ${policyVersion} checks passed`,
  }
}
