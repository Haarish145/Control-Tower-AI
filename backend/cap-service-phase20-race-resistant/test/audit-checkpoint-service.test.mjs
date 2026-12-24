import assert from 'node:assert/strict'
import {
  generateKeyPairSync,
} from 'node:crypto'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tmpdir } from 'node:os'
import {
  getAuditCheckpointData,
  recordAuditCheckpoint,
} from '../srv/lib/audit-checkpoint-service.js'

function createCheckpointFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'controltower-audit-checkpoints-'))
  const checkpointDirectory = join(directory, 'checkpoints')
  const privateKeyPath = join(directory, 'audit-private.pem')
  const publicKeyPath = join(directory, 'audit-public.pem')
  const keyPair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })

  writeFileSync(privateKeyPath, keyPair.privateKey, { mode: 0o600 })
  writeFileSync(publicKeyPath, keyPair.publicKey)

  return {
    directory: checkpointDirectory,
    temporaryDirectory: directory,
    checkpointDirectory,
    privateKeyPath,
    publicKeyPath,
  }
}

function auditEvent(eventType, deduplicationKey, status, occurredAt) {
  return {
    eventType,
    requestID: '2de12681-5ab2-485e-a82d-1200a360bb44',
    transactionHash: 'a'.repeat(64),
    status,
    deduplicationKey,
    occurredAt,
  }
}

test('writes idempotent, signed simulator and receipt checkpoints in one hash chain', () => {
  const fixture = createCheckpointFixture()

  try {
    const simulatorEvent = auditEvent(
      'SIMULATOR_EXECUTED',
      'receipt-jti-simulator',
      'SIMULATED',
      '2026-12-18T00:00:00.000Z',
    )
    const first = recordAuditCheckpoint(simulatorEvent, fixture)
    const duplicate = recordAuditCheckpoint(simulatorEvent, fixture)
    const second = recordAuditCheckpoint(auditEvent(
      'RECEIPT_CONSUMED',
      'receipt-jti-consumed',
      'CONSUMED',
      '2026-12-18T00:00:10.000Z',
    ), fixture)

    assert.equal(first.created, true)
    assert.equal(first.sequenceNumber, 1)
    assert.equal(duplicate.created, false)
    assert.equal(duplicate.checkpointID, first.checkpointID)
    assert.equal(second.created, true)
    assert.equal(second.sequenceNumber, 2)

    const history = getAuditCheckpointData(fixture)
    assert.equal(history.history.length, 2)
    assert.equal(history.history[0].chainStatus, 'VALID')
    assert.equal(history.history[0].events[0].eventType, 'RECEIPT_CONSUMED')
    assert.equal(history.history[1].chainStatus, 'VALID')
    assert.equal(history.history[1].events[0].eventType, 'SIMULATOR_EXECUTED')

    const files = readdirSync(fixture.checkpointDirectory)
    assert.equal(files.length, 2)
    const serialized = files
      .map(filename => readFileSync(join(fixture.checkpointDirectory, filename), 'utf8'))
      .join('\n')
    assert.equal(serialized.includes('receipt-jti-simulator'), false)
    assert.equal(serialized.includes('receipt-jti-consumed'), false)
    assert.equal(serialized.includes('a'.repeat(64)), true)
  } finally {
    rmSync(fixture.temporaryDirectory, { recursive: true, force: true })
  }
})

test('marks the changed checkpoint and its dependent chain invalid', () => {
  const fixture = createCheckpointFixture()

  try {
    recordAuditCheckpoint(auditEvent(
      'SIMULATOR_EXECUTED',
      'receipt-jti-one',
      'SIMULATED',
      '2026-12-18T00:00:00.000Z',
    ), fixture)
    recordAuditCheckpoint(auditEvent(
      'RECEIPT_CONSUMED',
      'receipt-jti-two',
      'CONSUMED',
      '2026-12-18T00:00:10.000Z',
    ), fixture)

    const firstPath = join(fixture.checkpointDirectory, 'audit-checkpoint-1.json')
    const checkpoint = JSON.parse(readFileSync(firstPath, 'utf8'))
    checkpoint.payload.events[0].status = 'TAMPERED'
    writeFileSync(firstPath, JSON.stringify(checkpoint, null, 2))

    const history = getAuditCheckpointData(fixture)
    assert.equal(history.history.length, 2)
    assert.equal(history.history[0].chainStatus, 'INVALID')
    assert.equal(history.history[1].chainStatus, 'INVALID')
  } finally {
    rmSync(fixture.temporaryDirectory, { recursive: true, force: true })
  }
})

test('rejects a mismatched audit signing key pair', () => {
  const fixture = createCheckpointFixture()
  const otherKeyPair = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  writeFileSync(fixture.privateKeyPath, otherKeyPair.privateKey, { mode: 0o600 })

  try {
    assert.throws(
      () => recordAuditCheckpoint(auditEvent(
        'SIMULATOR_EXECUTED',
        'receipt-jti-invalid-pair',
        'SIMULATED',
        '2026-12-18T00:00:00.000Z',
      ), fixture),
      /keys do not match/,
    )
  } finally {
    rmSync(fixture.temporaryDirectory, { recursive: true, force: true })
  }
})

test('fails closed when another writer holds the checkpoint chain lock', () => {
  const fixture = createCheckpointFixture()
  const lockPath = join(fixture.checkpointDirectory, '.audit-checkpoint.lock')
  mkdirSync(fixture.checkpointDirectory, { recursive: true })
  writeFileSync(lockPath, '')

  try {
    assert.throws(
      () => recordAuditCheckpoint(auditEvent(
        'SIMULATOR_EXECUTED',
        'receipt-jti-locked',
        'SIMULATED',
        '2026-12-18T00:00:00.000Z',
      ), fixture),
      /Another signed audit checkpoint write is in progress/,
    )
    assert.deepEqual(readdirSync(fixture.checkpointDirectory), ['.audit-checkpoint.lock'])
  } finally {
    rmSync(fixture.temporaryDirectory, { recursive: true, force: true })
  }
})

test('does not trust an unsigned checkpoint that claims a valid chain status', () => {
  const fixture = createCheckpointFixture()
  mkdirSync(fixture.checkpointDirectory, { recursive: true })
  writeFileSync(
    join(fixture.checkpointDirectory, 'audit-checkpoint-1.json'),
    JSON.stringify({
      payload: {
        sequenceNumber: 1,
        chainStatus: 'VALID',
      },
    }),
  )

  try {
    const history = getAuditCheckpointData(fixture)
    assert.equal(history.history[0].chainStatus, 'UNKNOWN')
    assert.equal(history.history[0].verificationReason, 'Checkpoint has no verifiable RSA signature')
  } finally {
    rmSync(fixture.temporaryDirectory, { recursive: true, force: true })
  }
})
