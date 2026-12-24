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

function getKeyID(publicKey) {
  return hash(publicKey.export({ type: 'spki', format: 'der' }))
}

function readCheckpointDocuments(directory, publicKey) {
  const files = checkpointFiles(directory)
  let previousFileHash = null
  let previousSequence = 0
  let previousVerified = true

  return files.map(file => {
    const filePath = path.join(directory, file.filename)
    const raw = readFileSync(filePath)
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

export function getAuditCheckpointData(options = {}) {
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
    publicKey = loadPublicKey(options.publicKeyPath ?? resolvePublicKeyPath())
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

export function recordAuditCheckpoint(event, options = {}) {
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
