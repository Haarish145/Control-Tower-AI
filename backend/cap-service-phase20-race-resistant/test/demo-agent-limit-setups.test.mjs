import test from 'node:test'
import assert from 'node:assert/strict'
import cds from '@sap/cds'
import {
  createDemoAgentLimitSetup,
  normalizeDemoAgentLimitSetup,
  provisionDemoAgentLimitSetup,
} from '../srv/lib/demo-agent-limit-setups.js'

const demoInput = {
  currency: 'INR',
  allowFrom: '0',
  allowTo: '50000',
  approvalFrom: '50000.01',
  approvalTo: '100000',
  denyFrom: '100000.01',
  denyTo: '',
}

function createStore() {
  const entities = new Map()
  const inserts = []
  let nextID = 0
  const listFor = entity => entities.get(entity) ?? []
  return {
    entities,
    inserts,
    uuid: () => `setup-id-${++nextID}`,
    findOne: async (entity, where) => listFor(entity)
      .find(row => Object.entries(where).every(([field, value]) => row[field] === value)) ?? null,
    insert: async (entity, values) => {
      entities.set(entity, [...listFor(entity), values])
      inserts.push({ entity, values })
    },
    update: async (entity, where, values) => {
      const rows = listFor(entity)
      const index = rows.findIndex(row =>
        Object.entries(where).every(([field, value]) => row[field] === value)
      )
      if (index < 0) return 0
      rows[index] = { ...rows[index], ...values }
      return 1
    },
  }
}

const now = () => new Date('2026-12-25T12:00:00.000Z')

test('normalizes currency amounts to cents and accepts adjacent, non-overlapping ranges', () => {
  assert.deepEqual(normalizeDemoAgentLimitSetup(demoInput), {
    currency: 'INR',
    allowFrom: '0.00',
    allowTo: '50000.00',
    approvalFrom: '50000.01',
    approvalTo: '100000.00',
    denyFrom: '100000.01',
    denyTo: null,
  })
})

test('rejects overlapping ranges and unsupported currencies', () => {
  assert.throws(
    () => normalizeDemoAgentLimitSetup({
      ...demoInput,
      approvalFrom: '50000.00',
    }),
    /ranges overlap/
  )
  assert.throws(
    () => normalizeDemoAgentLimitSetup({ ...demoInput, currency: 'EUR' }),
    /Choose INR, USD, or AED/
  )
})

test('creates a draft setup before provisioning an agent', async () => {
  const store = createStore()
  const setup = await createDemoAgentLimitSetup({
    data: demoInput,
    insert: store.insert,
    uuid: store.uuid,
    now,
    actor: 'admin@example.test',
  })

  assert.equal(setup.status, 'DRAFT')
  assert.equal(setup.currency, 'INR')
  assert.equal(setup.agentID, null)
  assert.equal(store.inserts.length, 1)
  assert.equal(store.inserts[0].values.createdBy, 'admin@example.test')
})

test('provisions an agent with scoped ranges and is idempotent', async () => {
  const store = createStore()
  const setup = await createDemoAgentLimitSetup({
    data: demoInput,
    insert: store.insert,
    uuid: store.uuid,
    now,
  })
  const options = {
    setupID: setup.setupID,
    ...store,
    now,
    actor: 'admin@example.test',
  }

  const result = await provisionDemoAgentLimitSetup(options)

  assert.equal(result.status, 'PROVISIONED')
  assert.equal(result.currency, 'INR')
  assert.equal(result.alreadyProvisioned, false)
  assert.match(result.agentName, /INR/)
  const policy = store.entities.get('controltower.db.ControlPolicy')[0]
  assert.equal(policy.agent_ID, result.agentID)
  assert.equal(policy.allowTo, '50000.00')
  assert.equal(policy.approvalFrom, '50000.01')
  assert.equal(policy.denyFrom, '100000.01')

  const insertsBeforeVerify = store.inserts.length
  const verified = await provisionDemoAgentLimitSetup(options)
  assert.equal(verified.alreadyProvisioned, true)
  assert.equal(store.inserts.length, insertsBeforeVerify)
})

test('allows only one concurrent provisioning attempt for a saved setup', async () => {
  const store = createStore()
  const setup = await createDemoAgentLimitSetup({
    data: demoInput,
    insert: store.insert,
    uuid: store.uuid,
    now,
  })
  const options = {
    setupID: setup.setupID,
    ...store,
    now,
  }

  const attempts = await Promise.allSettled([
    provisionDemoAgentLimitSetup(options),
    provisionDemoAgentLimitSetup(options),
  ])

  assert.equal(attempts.filter(attempt => attempt.status === 'fulfilled').length, 1)
  assert.equal(attempts.filter(attempt => attempt.status === 'rejected').length, 1)
  assert.equal(store.inserts.length, 4)
  assert.equal(store.entities.get('controltower.db.DemoAgentLimitSetup')[0].status, 'PROVISIONED')
})

test('verification rejects an active policy changed after provisioning', async () => {
  const store = createStore()
  const setup = await createDemoAgentLimitSetup({
    data: demoInput,
    insert: store.insert,
    uuid: store.uuid,
    now,
  })
  const options = { setupID: setup.setupID, ...store, now }
  const provisioned = await provisionDemoAgentLimitSetup(options)
  const policy = store.entities.get('controltower.db.ControlPolicy')[0]
  policy.allowTo = '50001.00'

  await assert.rejects(
    provisionDemoAgentLimitSetup(options),
    /policy no longer matches the saved setup/
  )
  assert.equal(provisioned.status, 'PROVISIONED')
})

test('persists the selected ranges and agent association in the CAP schema', async () => {
  const { INSERT, SELECT, UPDATE } = cds.ql
  const database = await cds.deploy('db/schema.cds').to('sqlite::memory:')
  try {
    const setup = await createDemoAgentLimitSetup({
      data: { ...demoInput, currency: 'AED' },
      insert: (entity, values) => database.run(INSERT.into(entity).entries(values)),
      now,
    })
    const result = await provisionDemoAgentLimitSetup({
      setupID: setup.setupID,
      findOne: (entity, where) => database.run(SELECT.one.from(entity).where(where)),
      insert: (entity, values) => database.run(INSERT.into(entity).entries(values)),
      update: (entity, where, values) =>
        database.run(UPDATE(entity).set(values).where(where)),
      now,
    })
    const savedSetup = await database.run(
      SELECT.one.from('controltower.db.DemoAgentLimitSetup')
        .where({ ID: setup.setupID })
    )
    const policy = await database.run(
      SELECT.one.from('controltower.db.ControlPolicy')
        .where({ agent_ID: result.agentID })
    )

    assert.equal(savedSetup.status, 'PROVISIONED')
    assert.equal(savedSetup.agent_ID, result.agentID)
    assert.equal(policy.currency, 'AED')
    assert.equal(String(policy.denyFrom), '100000.01')
    assert.equal(policy.denyTo, null)
  } finally {
    await database.disconnect()
    if (cds.db === database) cds.db = undefined
  }
})
