import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluatePolicyAmount } from '../srv/lib/policy-amount-decision.js'

const policy = {
  minimumAmount: '0.01',
  maximumAmount: '100000.00',
  approvalAboveAmount: '50000.00',
  policyVersion: 'POLICY-V1',
  currency: 'INR',
}

test('applies the INR PURCHASE policy at every inclusive/exclusive boundary', () => {
  const cases = [
    ['49999.99', 'ALLOW'],
    ['50000.00', 'ALLOW'],
    ['50000.01', 'APPROVAL_REQUIRED'],
    ['100000.00', 'APPROVAL_REQUIRED'],
    ['100000.01', 'DENY'],
  ]

  for (const [amount, expected] of cases) {
    assert.equal(
      evaluatePolicyAmount({ ...policy, amount }).decision,
      expected,
      `Unexpected decision for INR ${amount}`,
    )
  }
})

test('fails closed for malformed thresholds and invalid transaction amounts', () => {
  assert.equal(
    evaluatePolicyAmount({ ...policy, amount: 'not-an-amount' }).decision,
    'DENY',
  )
  assert.equal(
    evaluatePolicyAmount({
      ...policy,
      amount: '25000.00',
      maximumAmount: 'invalid',
    }).decision,
    'DENY',
  )
})

test('does not impose an approval threshold when the policy leaves it unset', () => {
  assert.equal(
    evaluatePolicyAmount({
      ...policy,
      amount: '75000.00',
      approvalAboveAmount: null,
    }).decision,
    'ALLOW',
  )
})

test('evaluates explicit non-overlapping ranges and denies unmatched amounts', () => {
  const customPolicy = {
    ...policy,
    allowFrom: '0.00',
    allowTo: '50000.00',
    approvalFrom: '50000.01',
    approvalTo: '100000.00',
    denyFrom: '100000.01',
    denyTo: null,
  }
  const cases = [
    ['50000.00', 'ALLOW'],
    ['50000.01', 'APPROVAL_REQUIRED'],
    ['100000.00', 'APPROVAL_REQUIRED'],
    ['100000.01', 'DENY'],
    ['150000.00', 'DENY'],
  ]

  for (const [amount, expected] of cases) {
    assert.equal(
      evaluatePolicyAmount({ ...customPolicy, amount }).decision,
      expected,
      `Unexpected custom-range decision for INR ${amount}`,
    )
  }
})

test('denies overlapping or malformed explicit ranges', () => {
  const overlapping = {
    ...policy,
    allowFrom: '0.00',
    allowTo: '60000.00',
    approvalFrom: '50000.00',
    approvalTo: '100000.00',
    denyFrom: '100000.01',
    denyTo: null,
  }
  assert.equal(
    evaluatePolicyAmount({ ...overlapping, amount: '55000.00' }).decision,
    'DENY',
  )

  assert.equal(
    evaluatePolicyAmount({
      ...overlapping,
      amount: '55000.00',
      approvalFrom: null,
    }).decision,
    'DENY',
  )
})
