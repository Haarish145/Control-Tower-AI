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
