import {
  createHash,
  createPrivateKey,
  createPublicKey,
  createSign,
  createVerify,
  randomUUID,
} from 'node:crypto'
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { getPostgresPool, isPostgresPersistence } from './postgres-persistence.js'

const CHECKPOINT_FILE_PATTERN = /^audit-checkpoint-([0-9]+)\.json$/
const SIGNATURE_ALGORITHM = 'RSA-SHA256'
const ALLOWED_EVENT_TYPES = new Set([
  'SIMULATOR_EXECUTED',
  'RECEIPT_CONSUMED',
])

function resolveCheckpointDirectory() {
  return process.env.CONTROLTOWER_AUDIT_CHECKPOINT_DIRECTORY
    ? path.resolve(process.env.CONTROLTOWER_AUDIT_CHECKPOINT_DIRECTORY)
    : 'D:/ControlTower-Audit-Checkpoints'
}

function resolvePublicKeyPath() {
  return process.env.CONTROLTOWER_AUDIT_CHECKPOINT_PUBLIC_KEY_PATH
    ? path.resolve(process.env.CONTROLTOWER_AUDIT_CHECKPOINT_PUBLIC_KEY_PATH)
    : path.resolve(process.cwd(), 'secrets', 'audit-checkpoint-public.pem')
}

function resolvePrivateKeyPath() {
  return process.env.CONTROLTOWER_AUDIT_CHECKPOINT_PRIVATE_KEY_PATH
    ? path.resolve(process.env.CONTROLTOWER_AUDIT_CHECKPOINT_PRIVATE_KEY_PATH)
    : path.resolve(process.cwd(), 'secrets', 'audit-checkpoint-private.pem')
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

function checkpointFiles(directory) {
  if (!existsSync(directory)) return []

  return readdirSync(directory)
    .map(filename => {
      const match = filename.match(CHECKPOINT_FILE_PATTERN)
      return match
        ? { filename, sequenceNumber: Number(match[1]) }
        : null
    })
    .filter(Boolean)
    .sort((left, right) => left.sequenceNumber - right.sequenceNumber)
}

function loadPublicKey(publicKeyPath) {
  if (!existsSync(publicKeyPath)) return null

  const publicKey = createPublicKey(readFileSync(publicKeyPath))
  if (publicKey.asymmetricKeyType !== 'rsa') {
    throw new Error('Audit checkpoint verification key must be RSA')
  }
  return publicKey
}

function loadConfiguredPublicKey(options) {
  const encoded = options.publicKeyB64 ?? process.env.CONTROLTOWER_AUDIT_CHECKPOINT_PUBLIC_KEY_B64
  if (encoded) {
    const publicKey = createPublicKey(Buffer.from(encoded, 'base64').toString('utf8'))
    if (publicKey.asymmetricKeyType !== 'rsa') {
      throw new Error('Audit checkpoint verification key must be RSA')
    }
    return publicKey
  }
  return loadPublicKey(options.publicKeyPath ?? resolvePublicKeyPath())
}

function loadConfiguredPrivateKey(options) {
  const encoded = options.privateKeyB64 ?? process.env.CONTROLTOWER_AUDIT_CHECKPOINT_PRIVATE_KEY_B64
  if (encoded) {
    const privateKey = createPrivateKey(Buffer.from(encoded, 'base64').toString('utf8'))
    if (privateKey.asymmetricKeyType !== 'rsa') {
      throw new Error('Audit checkpoint signing key must be RSA')
    }
    return privateKey
  }

  const privateKeyPath = options.privateKeyPath ?? resolvePrivateKeyPath()
  if (!existsSync(privateKeyPath)) return null
  const privateKey = createPrivateKey(readFileSync(privateKeyPath))
  if (privateKey.asymmetricKeyType !== 'rsa') {
    throw new Error('Audit checkpoint signing key must be RSA')
  }
  return privateKey
}

function getKeyID(publicKey) {
  return hash(publicKey.export({ type: 'spki', format: 'der' }))
}

function verifyCheckpointDocuments(files, publicKey) {
  let previousFileHash = null
  let previousSequence = 0
  let previousVerified = true

  return files.map(file => {
    const raw = file.raw ?? readFileSync(path.join(file.directory, file.filename))
    let checkpoint
    let parseError = ''
    try {
      checkpoint = JSON.parse(raw.toString('utf8'))
      if (!checkpoint || typeof checkpoint !== 'object') {
        checkpoint = {}
      }
    } catch (error) {
      checkpoint = {}
      parseError = `Checkpoint JSON is invalid: ${error.message}`
    }

    const payload = checkpoint.payload && typeof checkpoint.payload === 'object'
      ? checkpoint.payload
      : {}
    const signature = checkpoint.signature ?? {}
    const hasSignedFormat =
      signature.algorithm === SIGNATURE_ALGORITHM &&
      typeof signature.value === 'string'
    const expectedSequence = previousSequence + 1
    const sequenceValid =
      payload.sequenceNumber === file.sequenceNumber &&
      file.sequenceNumber === expectedSequence
    const expectedPreviousHash = previousSequence === 0
      ? null
      : previousFileHash
    const previousLinkValid =
      (payload.previousCheckpointHash ?? null) === expectedPreviousHash

    let chainStatus
    let verificationReason = parseError
    let verified = false

    if (parseError) {
      chainStatus = 'INVALID'
    } else if (hasSignedFormat) {
      if (!publicKey) {
        chainStatus = 'UNKNOWN'
        verificationReason = 'Audit checkpoint verification key is unavailable'
      } else {
        let signatureValid = false
        try {
          if (signature.keyID === getKeyID(publicKey)) {
            const verifier = createVerify(SIGNATURE_ALGORITHM)
            verifier.update(JSON.stringify(payload))
            verifier.end()
            signatureValid = verifier.verify(
              publicKey,
              Buffer.from(signature.value, 'base64')
            )
          }
        } catch {
          signatureValid = false
        }

        verified = signatureValid &&
          sequenceValid &&
          previousLinkValid &&
          previousVerified
        chainStatus = verified ? 'VALID' : 'INVALID'
        if (!signatureValid) {
          verificationReason = 'Checkpoint signature verification failed'
        } else if (!sequenceValid || !previousLinkValid || !previousVerified) {
          verificationReason = 'Checkpoint sequence or previous-hash link is invalid'
        }
      }
    } else {
      chainStatus = 'UNKNOWN'
      verificationReason = 'Checkpoint has no verifiable RSA signature'
    }

    previousFileHash = hash(raw)
    previousSequence = file.sequenceNumber
    previousVerified = verified

    const events = Array.isArray(payload.events)
      ? payload.events.map(event => ({
          eventID: String(event.eventID ?? ''),
          eventType: String(event.eventType ?? 'UNKNOWN'),
          requestID: String(event.requestID ?? ''),
          transactionHash: String(event.transactionHash ?? ''),
          status: String(event.status ?? 'UNKNOWN'),
          occurredAt: event.occurredAt ?? null,
        }))
      : []

    return {
      filename: file.filename,
      fileHash: previousFileHash,
      verified,
      checkpointID: payload.checkpointID ?? null,
      sequenceNumber: payload.sequenceNumber ?? file.sequenceNumber,
      createdAt: payload.createdAt ?? null,
      eventCount: payload.eventCount ?? events.length,
      chainStatus,
      verificationReason,
      algorithm: signature.algorithm ?? null,
      events,
    }
  })
}

function readCheckpointDocuments(directory, publicKey) {
  return verifyCheckpointDocuments(
    checkpointFiles(directory).map(file => ({
      ...file,
      directory,
      raw: readFileSync(path.join(directory, file.filename)),
    })),
    publicKey,
  )
}

export function getAuditCheckpointData(options = {}) {
  if (isPostgresPersistence()) {
    return getPostgresAuditCheckpointData(options)
  }

  const directory = options.directory ?? resolveCheckpointDirectory()
  if (!existsSync(directory)) {
    return {
      available: false,
      latest: null,
      history: [],
      verificationError: '',
    }
  }

  const files = checkpointFiles(directory)
  if (!files.length) {
    return {
      available: true,
      latest: null,
      history: [],
      verificationError: '',
    }
  }

  let publicKey = null
  let verificationError = ''
  try {
    publicKey = loadConfiguredPublicKey(options)
    if (!publicKey) {
      verificationError = 'Audit checkpoint verification key is unavailable'
    }
  } catch (error) {
    verificationError = `Audit checkpoint verification key is invalid: ${error.message}`
  }

  const history = readCheckpointDocuments(directory, publicKey)
    .sort((left, right) =>
      Number(right.sequenceNumber ?? 0) - Number(left.sequenceNumber ?? 0)
    )
    .slice(0, 20)
    .map(({ fileHash, verified, ...checkpoint }) => checkpoint)

  return {
    available: true,
    latest: history[0] ?? null,
    history,
    verificationError,
  }
}

async function getPostgresAuditCheckpointData(options = {}) {
  const result = await getPostgresPool().query(
    `SELECT sequence_number, document_json
     FROM controltower_audit_checkpoints
     ORDER BY sequence_number`,
  )
  const rows = result.rows
  if (!rows.length) {
    return {
      available: true,
      latest: null,
      history: [],
      verificationError: '',
    }
  }

  let publicKey = null
  let verificationError = ''
  try {
    publicKey = loadConfiguredPublicKey(options)
    if (!publicKey) {
      verificationError = 'Audit checkpoint verification key is unavailable'
    }
  } catch (error) {
    verificationError = `Audit checkpoint verification key is invalid: ${error.message}`
  }

  const documents = verifyCheckpointDocuments(
    rows.map(row => ({
      filename: `audit-checkpoint-${row.sequence_number}.json`,
      sequenceNumber: Number(row.sequence_number),
      raw: Buffer.from(row.document_json, 'utf8'),
    })),
    publicKey,
  )
  const history = documents
    .sort((left, right) =>
      Number(right.sequenceNumber ?? 0) - Number(left.sequenceNumber ?? 0)
    )
    .slice(0, 20)
    .map(({ fileHash, verified, ...checkpoint }) => checkpoint)

  return {
    available: true,
    latest: history[0] ?? null,
    history,
    verificationError,
  }
}

function recordCheckpointWhileLocked(event, options = {}) {
  if (!ALLOWED_EVENT_TYPES.has(event?.eventType)) {
    throw new Error('Unsupported audit checkpoint event type')
  }
  if (
    typeof event.requestID !== 'string' ||
    !event.requestID ||
    typeof event.transactionHash !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(event.transactionHash) ||
    typeof event.status !== 'string' ||
    !event.status ||
    typeof event.deduplicationKey !== 'string' ||
    !event.deduplicationKey
  ) {
    throw new Error('Audit checkpoint event metadata is incomplete')
  }

  const directory = options.directory ?? resolveCheckpointDirectory()
  const privateKeyPath = options.privateKeyPath ?? resolvePrivateKeyPath()
  const publicKeyPath = options.publicKeyPath ?? resolvePublicKeyPath()
  mkdirSync(directory, { recursive: true })

  if (!existsSync(privateKeyPath)) {
    throw new Error('Audit checkpoint signing key is unavailable')
  }

  const privateKey = createPrivateKey(readFileSync(privateKeyPath))
  const publicKey = loadPublicKey(publicKeyPath)
  if (!publicKey || privateKey.asymmetricKeyType !== 'rsa') {
    throw new Error('A valid RSA audit checkpoint key pair is required')
  }

  const keyProbe = Buffer.from('CONTROLTOWER audit checkpoint key-pair check')
  const keyProbeSigner = createSign(SIGNATURE_ALGORITHM)
  keyProbeSigner.update(keyProbe)
  keyProbeSigner.end()
  const keyProbeSignature = keyProbeSigner.sign(privateKey)
  const keyProbeVerifier = createVerify(SIGNATURE_ALGORITHM)
  keyProbeVerifier.update(keyProbe)
  keyProbeVerifier.end()
  if (!keyProbeVerifier.verify(publicKey, keyProbeSignature)) {
    throw new Error('Audit checkpoint signing and verification keys do not match')
  }

  const documents = readCheckpointDocuments(directory, publicKey)
  if (documents.some(document => !document.verified)) {
    throw new Error('Existing audit checkpoint chain is not locally verifiable')
  }

  const eventID = hash(`${event.eventType}:${event.deduplicationKey}`)
  const existingCheckpoint = documents.find(document =>
    document.events.some(existingEvent => existingEvent.eventID === eventID)
  )
  if (existingCheckpoint) {
    return {
      checkpointID: existingCheckpoint.checkpointID,
      sequenceNumber: existingCheckpoint.sequenceNumber,
      createdAt: existingCheckpoint.createdAt,
      eventCount: existingCheckpoint.eventCount,
      created: false,
    }
  }

  const sequenceNumber = documents.length
    ? documents[documents.length - 1].sequenceNumber + 1
    : 1
  const createdAt = event.occurredAt ?? new Date().toISOString()
  const occurredAt = new Date(createdAt)
  if (Number.isNaN(occurredAt.getTime())) {
    throw new Error('Audit checkpoint event timestamp is invalid')
  }

  const payload = {
    checkpointID: randomUUID(),
    sequenceNumber,
    createdAt: occurredAt.toISOString(),
    eventCount: 1,
    chainStatus: 'VALID',
    previousCheckpointHash: documents.length
      ? documents[documents.length - 1].fileHash
      : null,
    events: [{
      eventID,
      eventType: event.eventType,
      requestID: event.requestID,
      transactionHash: event.transactionHash.toLowerCase(),
      status: event.status,
      occurredAt: occurredAt.toISOString(),
    }],
  }
  const signer = createSign(SIGNATURE_ALGORITHM)
  signer.update(JSON.stringify(payload))
  signer.end()

  const checkpoint = {
    payload,
    signature: {
      algorithm: SIGNATURE_ALGORITHM,
      keyID: getKeyID(publicKey),
      value: signer.sign(privateKey).toString('base64'),
    },
  }
  const filename = `audit-checkpoint-${sequenceNumber}.json`
  const targetPath = path.join(directory, filename)
  const temporaryPath = `${targetPath}.${randomUUID()}.tmp`

  try {
    writeFileSync(temporaryPath, `${JSON.stringify(checkpoint, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    })
    linkSync(temporaryPath, targetPath)
    unlinkSync(temporaryPath)
  } catch (error) {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath)
    throw new Error(`Could not persist signed audit checkpoint: ${error.message}`)
  }

  return {
    checkpointID: payload.checkpointID,
    sequenceNumber,
    createdAt: payload.createdAt,
    eventCount: payload.eventCount,
    created: true,
  }
}

async function recordPostgresAuditCheckpoint(event, options = {}) {
  if (!ALLOWED_EVENT_TYPES.has(event?.eventType)) {
    throw new Error('Unsupported audit checkpoint event type')
  }
  if (
    typeof event.requestID !== 'string' ||
    !event.requestID ||
    typeof event.transactionHash !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(event.transactionHash) ||
    typeof event.status !== 'string' ||
    !event.status ||
    typeof event.deduplicationKey !== 'string' ||
    !event.deduplicationKey
  ) {
    throw new Error('Audit checkpoint event metadata is incomplete')
  }

  const privateKey = loadConfiguredPrivateKey(options)
  const publicKey = loadConfiguredPublicKey(options)
  if (!privateKey || !publicKey) {
    throw new Error('Audit checkpoint signing key pair is unavailable')
  }

  const keyProbe = Buffer.from('CONTROLTOWER audit checkpoint key-pair check')
  const keyProbeSigner = createSign(SIGNATURE_ALGORITHM)
  keyProbeSigner.update(keyProbe)
  keyProbeSigner.end()
  const keyProbeSignature = keyProbeSigner.sign(privateKey)
  const keyProbeVerifier = createVerify(SIGNATURE_ALGORITHM)
  keyProbeVerifier.update(keyProbe)
  keyProbeVerifier.end()
  if (!keyProbeVerifier.verify(publicKey, keyProbeSignature)) {
    throw new Error('Audit checkpoint signing and verification keys do not match')
  }

  const pool = getPostgresPool()
  const client = await pool.connect()
  let transactionOpen = false
  try {
    await client.query('BEGIN')
    transactionOpen = true
    const unsignedLock = BigInt(`0x${hash('CONTROLTOWER_AUDIT_CHECKPOINT_CHAIN').slice(0, 16)}`)
    const maxSignedLock = (1n << 63n) - 1n
    const lockID = unsignedLock > maxSignedLock
      ? unsignedLock - (1n << 64n)
      : unsignedLock
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockID.toString()])

    const stored = await client.query(
      `SELECT sequence_number, document_json, file_hash
       FROM controltower_audit_checkpoints
       ORDER BY sequence_number`,
    )
    const rows = stored.rows
    const documents = verifyCheckpointDocuments(
      rows.map(row => ({
        filename: `audit-checkpoint-${row.sequence_number}.json`,
        sequenceNumber: Number(row.sequence_number),
        raw: Buffer.from(row.document_json, 'utf8'),
      })),
      publicKey,
    )
    if (documents.some((document, index) =>
      !document.verified || document.fileHash !== rows[index].file_hash
    )) {
      throw new Error('Existing audit checkpoint chain is not locally verifiable')
    }

    const eventID = hash(`${event.eventType}:${event.deduplicationKey}`)
    const existing = await client.query(
      `SELECT checkpoint.document_json
       FROM controltower_audit_checkpoint_events AS event
       JOIN controltower_audit_checkpoints AS checkpoint
         ON checkpoint.sequence_number = event.sequence_number
       WHERE event.event_id = $1`,
      [eventID],
    )
    if (existing.rowCount) {
      const checkpoint = JSON.parse(existing.rows[0].document_json).payload
      await client.query('COMMIT')
      transactionOpen = false
      return {
        checkpointID: checkpoint.checkpointID,
        sequenceNumber: checkpoint.sequenceNumber,
        createdAt: checkpoint.createdAt,
        eventCount: checkpoint.eventCount,
        created: false,
      }
    }

    const sequenceNumber = rows.length
      ? Number(rows[rows.length - 1].sequence_number) + 1
      : 1
    const createdAt = event.occurredAt ?? new Date().toISOString()
    const occurredAt = new Date(createdAt)
    if (Number.isNaN(occurredAt.getTime())) {
      throw new Error('Audit checkpoint event timestamp is invalid')
    }

    const payload = {
      checkpointID: randomUUID(),
      sequenceNumber,
      createdAt: occurredAt.toISOString(),
      eventCount: 1,
      chainStatus: 'VALID',
      previousCheckpointHash: documents.length
        ? documents[documents.length - 1].fileHash
        : null,
      events: [{
        eventID,
        eventType: event.eventType,
        requestID: event.requestID,
        transactionHash: event.transactionHash.toLowerCase(),
        status: event.status,
        occurredAt: occurredAt.toISOString(),
      }],
    }
    const signer = createSign(SIGNATURE_ALGORITHM)
    signer.update(JSON.stringify(payload))
    signer.end()
    const checkpoint = {
      payload,
      signature: {
        algorithm: SIGNATURE_ALGORITHM,
        keyID: getKeyID(publicKey),
        value: signer.sign(privateKey).toString('base64'),
      },
    }
    const documentJSON = `${JSON.stringify(checkpoint, null, 2)}\n`
    const fileHash = hash(Buffer.from(documentJSON, 'utf8'))
    await client.query(
      `INSERT INTO controltower_audit_checkpoints
        (sequence_number, checkpoint_id, document_json, file_hash, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [sequenceNumber, payload.checkpointID, documentJSON, fileHash, payload.createdAt],
    )
    await client.query(
      `INSERT INTO controltower_audit_checkpoint_events (event_id, sequence_number)
       VALUES ($1, $2)`,
      [eventID, sequenceNumber],
    )
    await client.query('COMMIT')
    transactionOpen = false

    return {
      checkpointID: payload.checkpointID,
      sequenceNumber: payload.sequenceNumber,
      createdAt: payload.createdAt,
      eventCount: payload.eventCount,
      created: true,
    }
  } catch (error) {
    if (transactionOpen) await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export function recordAuditCheckpoint(event, options = {}) {
  if (isPostgresPersistence()) {
    return recordPostgresAuditCheckpoint(event, options)
  }

  const directory = options.directory ?? resolveCheckpointDirectory()
  mkdirSync(directory, { recursive: true })

  const lockPath = path.join(directory, '.audit-checkpoint.lock')
  let lockDescriptor
  try {
    lockDescriptor = openSync(lockPath, 'wx', 0o600)
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error('Another signed audit checkpoint write is in progress')
    }
    throw error
  }

  try {
    return recordCheckpointWhileLocked(event, { ...options, directory })
  } finally {
    try {
      closeSync(lockDescriptor)
    } finally {
      unlinkSync(lockPath)
    }
  }
}
