export function isSuccessfulActionResponse(responseOk, payload) {
  if (!responseOk || !payload || typeof payload !== 'object') return false

  return payload.accepted !== false &&
    payload.consumed !== false &&
    payload.success !== false &&
    !payload.error
}

export function isSuccessfulSimulatorExecution(action, responseOk, payload) {
  return action === 'executeAtSAP' &&
    isSuccessfulActionResponse(responseOk, payload) &&
    payload.accepted === true
}
