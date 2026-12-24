import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isSuccessfulActionResponse,
  isSuccessfulSimulatorExecution,
} from '../src/operation-result.js'

test('invalid receipt responses are not presented as successful actions', () => {
  assert.equal(isSuccessfulActionResponse(true, {
    consumed: false,
    status: 'INVALID_RECEIPT',
  }), false)
})

test('rejected proposals are not presented as successful actions', () => {
  assert.equal(isSuccessfulActionResponse(true, {
    accepted: false,
    reason: 'Proposal request ID has already been used',
  }), false)
})

test('HTTP errors remain failures even if the body contains a positive result', () => {
  assert.equal(isSuccessfulActionResponse(false, { consumed: true }), false)
})

test('a completed governance decision is successful even when its decision is DENY', () => {
  assert.equal(isSuccessfulActionResponse(true, { decision: 'DENY' }), true)
})

test('missing action payloads are not reported as successful', () => {
  assert.equal(isSuccessfulActionResponse(true, null), false)
})

test('execution fields clear only after a successful simulated execution', () => {
  assert.equal(isSuccessfulSimulatorExecution('executeAtSAP', true, {
    accepted: true,
  }), true)
  assert.equal(isSuccessfulSimulatorExecution('executeAtSAP', true, {
    accepted: false,
    status: 'SIMULATED',
  }), false)
  assert.equal(isSuccessfulSimulatorExecution('executeAtSAP', true, {
    accepted: true,
    error: { message: 'Simulator execution failed' },
  }), false)
  assert.equal(isSuccessfulSimulatorExecution('executeAtSAP', false, {
    accepted: true,
    status: 'SIMULATED',
  }), false)
  assert.equal(isSuccessfulSimulatorExecution('authorizeExecution', true, {
    accepted: true,
    status: 'SIMULATED',
  }), false)
})
