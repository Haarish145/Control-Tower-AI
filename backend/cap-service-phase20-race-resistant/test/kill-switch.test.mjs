import { testCredential } from './helpers/test-auth.mjs'

const base = process.env.CONTROLTOWER_API_URL
if (!base) throw new Error('Set CONTROLTOWER_API_URL to an isolated CAP test service.')

function credential(username) {
  return testCredential(username)
}

async function request(username, path, method = 'GET', body) {
  const response = await fetch(base + path, {
    method,
    headers: {
      Authorization: credential(username),
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let payload
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    payload = text
  }
  return { status: response.status, payload }
}

async function main() {
  const agentID = '2da7e5e0-60ca-485d-8b34-cf5c9829c607'

  const suspend = await request('ADMINISTRATOR_TEST_USER', '/suspendAgent', 'POST', {
    agentID,
    reason: 'Automated kill-switch acceptance test',
  })
  if (suspend.status !== 200 || suspend.payload.status !== 'SUSPENDED') {
    throw new Error(`Suspend failed: HTTP ${suspend.status} ${JSON.stringify(suspend.payload)}`)
  }

  const blocked = await request('REQUESTER_TEST_USER', '/Requests', 'POST', {
    agent_ID: agentID,
    actionType: 'PURCHASE',
    payload: JSON.stringify({ purpose: 'Kill-switch negative test' }),
    amount: '100.00',
    currency: 'INR',
  })
  if (blocked.status !== 403) {
    throw new Error(`Suspended agent request expected HTTP 403, received ${blocked.status}`)
  }

  const suspensions = await request('ADMINISTRATOR_TEST_USER', '/AgentSuspensions?$top=10&$orderby=suspendedAt desc')
  if (suspensions.status !== 200) {
    throw new Error(`Suspension evidence query failed: HTTP ${suspensions.status}`)
  }
  const evidence = suspensions.payload.value?.find(item => item.agent_ID === agentID && item.status === 'SUSPENDED')
  if (!evidence) throw new Error('Suspension evidence was not persisted')

  const reactivate = await request('ADMINISTRATOR_TEST_USER', '/reactivateAgent', 'POST', {
    agentID,
    reason: 'Automated kill-switch acceptance test completed',
  })
  if (reactivate.status !== 200 || reactivate.payload.status !== 'ACTIVE') {
    throw new Error(`Reactivate failed: HTTP ${reactivate.status} ${JSON.stringify(reactivate.payload)}`)
  }

  console.log(JSON.stringify({
    suspendStatus: suspend.status,
    blockedRequestStatus: blocked.status,
    suspensionEvidence: evidence.status,
    reactivateStatus: reactivate.status,
  }, null, 2))
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
