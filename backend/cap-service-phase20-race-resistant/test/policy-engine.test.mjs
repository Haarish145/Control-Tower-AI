import { testCredential } from './helpers/test-auth.mjs'

const base = process.env.CONTROLTOWER_API_URL
if (!base) throw new Error('Set CONTROLTOWER_API_URL to an isolated CAP test service.')

function credential(username) {
  return testCredential(username)
}

async function call(amount) {
  const headers = {
    Authorization: credential('REQUESTER_TEST_USER'),
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }

  const createResponse = await fetch(`${base}/Requests`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      agent_ID: '2da7e5e0-60ca-485d-8b34-cf5c9829c607',
      actionType: 'PURCHASE',
      payload: JSON.stringify({ purpose: `POLICY_TEST_${amount}` }),
      amount: String(amount),
      currency: 'INR',
    }),
  })
  const created = await createResponse.json()
  if (!createResponse.ok || !created.ID) {
    throw new Error(`Request creation failed: HTTP ${createResponse.status}: ${JSON.stringify(created)}`)
  }

  const evaluateResponse = await fetch(`${base}/evaluateRequest`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ requestID: created.ID }),
  })
  const evaluated = await evaluateResponse.json()
  if (!evaluateResponse.ok) {
    throw new Error(`Policy evaluation failed: HTTP ${evaluateResponse.status}`)
  }

  return { requestID: created.ID, ...evaluated }
}

async function main() {
  const cases = [
    { amount: '49999.99', expected: 'ALLOW' },
    { amount: '50000.00', expected: 'ALLOW' },
    { amount: '50000.01', expected: 'APPROVAL_REQUIRED' },
    { amount: '100000.00', expected: 'APPROVAL_REQUIRED' },
    { amount: '100000.01', expected: 'DENY' },
  ]
  const results = []

  for (const testCase of cases) {
    const result = await call(testCase.amount)
    results.push({
      amount: testCase.amount,
      expected: testCase.expected,
      actual: result.decision,
      passed: result.decision === testCase.expected,
    })
  }

  console.log(JSON.stringify({ cases: results }, null, 2))

  if (results.some(result => !result.passed)) process.exitCode = 1
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
