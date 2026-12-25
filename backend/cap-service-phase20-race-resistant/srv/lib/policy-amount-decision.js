function optionalAmount(value) {
  if (value === null || value === undefined || value === '') return null
  const amount = Number(value)
  return Number.isFinite(amount) ? amount : Number.NaN
}

function amountInMinorUnits(value) {
  if (value === null || value === undefined || value === '') return Number.NaN
  const amount = Number(value)
  if (!Number.isFinite(amount) || amount < 0) return Number.NaN
  const minorUnits = Math.round(amount * 100)
  if (
    !Number.isSafeInteger(minorUnits) ||
    Math.abs(amount * 100 - minorUnits) > 0.000001
  ) {
    return Number.NaN
  }
  return minorUnits
}

function evaluateCustomRanges({ amount, currency, policyVersion, ranges }) {
  const transactionAmount = amountInMinorUnits(amount)
  if (!Number.isFinite(transactionAmount) || transactionAmount <= 0) {
    return {
      decision: 'DENY',
      reason: 'Transaction amount must be a positive number with at most two decimal places.',
    }
  }

  const normalized = ranges.map(range => {
    const from = amountInMinorUnits(range.from)
    const to = range.to === null || range.to === undefined || range.to === ''
      ? null
      : amountInMinorUnits(range.to)
    if (
      !Number.isFinite(from) ||
      (to !== null && (!Number.isFinite(to) || to < from))
    ) {
      return null
    }
    return { ...range, from, to }
  })

  if (normalized.some(range => range === null)) {
    return {
      decision: 'DENY',
      reason: 'Policy decision ranges are invalid.',
    }
  }

  for (let first = 0; first < normalized.length; first += 1) {
    for (let second = first + 1; second < normalized.length; second += 1) {
      const left = normalized[first]
      const right = normalized[second]
      const leftBeforeRight = left.to !== null && left.to < right.from
      const rightBeforeLeft = right.to !== null && right.to < left.from
      if (!leftBeforeRight && !rightBeforeLeft) {
        return {
          decision: 'DENY',
          reason: 'Policy decision ranges overlap; the transaction is denied until the policy is corrected.',
        }
      }
    }
  }

  const match = normalized.find(range =>
    transactionAmount >= range.from &&
    (range.to === null || transactionAmount <= range.to)
  )
  if (!match) {
    return {
      decision: 'DENY',
      reason: 'No configured decision range matched; unmatched amounts are denied.',
    }
  }

  if (match.decision === 'DENY') {
    return {
      decision: 'DENY',
      reason: `Policy ${policyVersion} denies this ${currency} amount.`,
    }
  }
  if (match.decision === 'APPROVAL_REQUIRED') {
    return {
      decision: 'APPROVAL_REQUIRED',
      reason: `Policy ${policyVersion} requires approval for this ${currency} amount.`,
    }
  }
  return {
    decision: 'ALLOW',
    reason: `Policy ${policyVersion} allows this ${currency} amount.`,
  }
}

export function evaluatePolicyAmount({
  amount,
  minimumAmount,
  maximumAmount,
  approvalAboveAmount,
  policyVersion,
  currency,
  allowFrom,
  allowTo,
  approvalFrom,
  approvalTo,
  denyFrom,
  denyTo,
}) {
  const transactionAmount = Number(amount)
  if (!Number.isFinite(transactionAmount) || transactionAmount <= 0) {
    return {
      decision: 'DENY',
      reason: 'Transaction amount must be a positive number.',
    }
  }

  const hasCustomRanges = [
    allowFrom,
    allowTo,
    approvalFrom,
    approvalTo,
    denyFrom,
    denyTo,
  ].some(value => value !== null && value !== undefined)
  if (hasCustomRanges) {
    return evaluateCustomRanges({
      amount,
      currency,
      policyVersion,
      ranges: [
        { decision: 'ALLOW', from: allowFrom, to: allowTo },
        { decision: 'APPROVAL_REQUIRED', from: approvalFrom, to: approvalTo },
        { decision: 'DENY', from: denyFrom, to: denyTo },
      ],
    })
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
