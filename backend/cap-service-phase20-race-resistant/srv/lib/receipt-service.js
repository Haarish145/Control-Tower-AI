
import {
    SignJWT,
    jwtVerify,
    decodeProtectedHeader,
    importPKCS8,
    importSPKI
} from 'jose';

import { readFile } from 'node:fs/promises';
import { readFileSync, realpathSync } from 'node:fs';
import { randomUUID, createHash, randomBytes, createPrivateKey, createPublicKey, createSign, createVerify } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPostgresPool, isPostgresPersistence } from './postgres-persistence.js';

const ISSUER = 'CONTROLTOWER_AI';
const AUDIENCE = 'SAP_ABAP_RAP';
const RECEIPT_LIFETIME_SECONDS = 120;

const PROJECT_ROOT = fileURLToPath(
    new URL('../../', import.meta.url)
);

const KEY_DATABASE_PATH = process.env.CONTROLTOWER_KEY_DATABASE_PATH
    ? resolve(process.env.CONTROLTOWER_KEY_DATABASE_PATH)
    : resolve(PROJECT_ROOT, 'data/controltower-key-registry.sqlite');

const KEY_DB = isPostgresPersistence() ? null : new DatabaseSync(KEY_DATABASE_PATH);

function resolveKeyPath(keyPath) {
    if (!keyPath || typeof keyPath !== 'string') throw new Error('Signing key path is invalid');
    const projectRoot = realpathSync(PROJECT_ROOT);
    const absolutePath = resolve(projectRoot, keyPath);
    const relativePath = relative(projectRoot, absolutePath);
    if (isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith('..' + sep)) throw new Error('Signing key path escapes project root');
    const canonicalPath = realpathSync(absolutePath);
    const canonicalRelativePath = relative(projectRoot, canonicalPath);
    if (isAbsolute(canonicalRelativePath) || canonicalRelativePath === '..' || canonicalRelativePath.startsWith('..' + sep)) throw new Error('Signing key symlink escapes project root');
    return canonicalPath;
}

KEY_DB?.exec(`
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS SigningKeys (
        keyID TEXT PRIMARY KEY,
        publicKeyPath TEXT NOT NULL,
        privateKeyPath TEXT,
        revoked INTEGER NOT NULL DEFAULT 0,
        revokedAt TEXT,
        createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS RegistrySettings (
        settingKey TEXT PRIMARY KEY,
        settingValue TEXT NOT NULL
    );
`);

function getKeyRecord(keyID) {
    return KEY_DB.prepare(`
        SELECT keyID, publicKeyPath, privateKeyPath, revoked
        FROM SigningKeys
        WHERE keyID = ?
    `).get(keyID);
}

async function getPostgresKeyRecord(keyID) {
    const result = await getPostgresPool().query(
        `SELECT key_id, public_key_pem, revoked
         FROM controltower_signing_keys
         WHERE key_id = $1`,
        [keyID],
    );
    const entry = result.rows[0];
    return entry
        ? {
            keyID: entry.key_id,
            publicKeyPem: entry.public_key_pem,
            revoked: entry.revoked,
        }
        : undefined;
}

function getActiveKeyID() {
    const setting = KEY_DB.prepare(`
        SELECT settingValue
        FROM RegistrySettings
        WHERE settingKey = ?
    `).get('activeSigningKeyID');

    if (!setting) {
        throw new Error('Active signing key is not configured');
    }

    return setting.settingValue;
}

async function getPostgresActiveKeyID() {
    const result = await getPostgresPool().query(
        `SELECT setting_value
         FROM controltower_registry_settings
         WHERE setting_key = $1`,
        ['activeSigningKeyID'],
    );
    const activeKeyID = result.rows[0]?.setting_value;
    if (!activeKeyID) {
        throw new Error('Active signing key is not configured');
    }
    return activeKeyID;
}

function recordKeyAudit({
    keyID,
    operation,
    performedBy,
    result,
    details
}) {
    const previousEvent = KEY_DB.prepare(`
        SELECT eventHash
        FROM KeyManagementAudit
        ORDER BY rowid DESC
        LIMIT 1
    `).get();

    const previousHash = previousEvent?.eventHash || 'GENESIS';

    const event = {
        eventID: randomUUID(),
        keyID: keyID || 'UNKNOWN',
        operation,
        performedBy,
        eventTime: new Date().toISOString()
            .replace('T', ' ')
            .replace(/\.\d{3}Z$/, ''),
        result,
        details: details || null,
        previousHash
    };

    const eventHash = createHash('sha256')
        .update(JSON.stringify(event), 'utf8')
        .digest('hex');

    KEY_DB.prepare(`
        INSERT INTO KeyManagementAudit
        (
            eventID,
            keyID,
            operation,
            performedBy,
            eventTime,
            result,
            details,
            previousHash,
            eventHash
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        event.eventID,
        event.keyID,
        event.operation,
        event.performedBy,
        event.eventTime,
        event.result,
        event.details,
        event.previousHash,
        eventHash
    );

    return {
        eventID: event.eventID,
        previousHash,
        eventHash
    };
}


function validateSigningKeyPair(entry) {
    if (!entry.publicKeyPath || !entry.privateKeyPath) throw new Error('Signing key pair paths are incomplete');
    const privateKey = createPrivateKey(readFileSync(resolveKeyPath(entry.privateKeyPath), 'utf8'));
    const publicKey = createPublicKey(readFileSync(resolveKeyPath(entry.publicKeyPath), 'utf8'));
    if (privateKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyType !== 'rsa') throw new Error('Signing key pair must use RSA keys');
    const challenge = randomBytes(32);
    const signer = createSign('RSA-SHA256'); signer.update(challenge); signer.end();
    const signature = signer.sign(privateKey);
    const verifier = createVerify('RSA-SHA256'); verifier.update(challenge); verifier.end();
    if (!verifier.verify(publicKey, signature)) throw new Error('Signing public and private keys do not match');
    return true;
}

export function activateSigningKey(
    keyID,
    performedBy = 'LOCAL_OPERATOR'
) {
    if (isPostgresPersistence()) {
        throw new Error('Hosted signing keys are rotated through the deployment secret configuration');
    }

    try {
        KEY_DB.exec('BEGIN IMMEDIATE');

        const entry = getKeyRecord(keyID);

        if (!entry) {
            throw new Error('Unknown signing key ID');
        }

        if (entry.revoked) {
            throw new Error('Cannot activate a revoked signing key');
        }

        if (!entry.privateKeyPath) {
            throw new Error('Signing private key is unavailable');
        }

        validateSigningKeyPair(entry);

        KEY_DB.prepare(`
            UPDATE RegistrySettings
            SET settingValue = ?
            WHERE settingKey = ?
        `).run(keyID, 'activeSigningKeyID');

        recordKeyAudit({
            keyID,
            operation: 'KEY_ACTIVATED',
            performedBy,
            result: 'SUCCESS',
            details: 'Signing key activated'
        });

        KEY_DB.exec('COMMIT');

        return {
            success: true,
            activeKeyID: getActiveKeyID()
        };

    } catch (error) {
        try {
            KEY_DB.exec('ROLLBACK');
        } catch {}

        recordKeyAudit({
            keyID,
            operation: 'KEY_ACTIVATION',
            performedBy,
            result: 'FAILURE',
            details: error.message
        });

        throw error;
    }
}

export function revokeKey(
    keyID,
    performedBy = 'LOCAL_OPERATOR'
) {
    if (isPostgresPersistence()) {
        throw new Error('Hosted signing keys are managed through the deployment secret configuration');
    }

    try {
        KEY_DB.exec('BEGIN IMMEDIATE');

        const entry = getKeyRecord(keyID);

        if (!entry) {
            throw new Error('Unknown key ID');
        }

        if (keyID === getActiveKeyID()) {
            throw new Error('Cannot revoke the active signing key');
        }

        if (entry.revoked) {
            throw new Error('Signing key is already revoked');
        }

        KEY_DB.prepare(`
            UPDATE SigningKeys
            SET revoked = 1,
                revokedAt = CURRENT_TIMESTAMP
            WHERE keyID = ?
              AND revoked = 0
        `).run(keyID);

        recordKeyAudit({
            keyID,
            operation: 'KEY_REVOKED',
            performedBy,
            result: 'SUCCESS',
            details: 'Signing key revoked'
        });

        KEY_DB.exec('COMMIT');

        return {
            success: true,
            revokedKeyID: keyID
        };

    } catch (error) {
        try {
            KEY_DB.exec('ROLLBACK');
        } catch {}

        recordKeyAudit({
            keyID,
            operation: 'KEY_REVOCATION',
            performedBy,
            result: 'FAILURE',
            details: error.message
        });

        throw error;
    }
}


async function getPrivateKey() {
    const activeKeyID = isPostgresPersistence()
        ? await getPostgresActiveKeyID()
        : getActiveKeyID();
    const activeKey = isPostgresPersistence()
        ? await getPostgresKeyRecord(activeKeyID)
        : getKeyRecord(activeKeyID);

    if (
        !activeKey ||
        activeKey.revoked ||
        (!isPostgresPersistence() && !activeKey.privateKeyPath)
    ) {
        throw new Error('Active signing key is unavailable or revoked');
    }

    if (isPostgresPersistence()) {
        const encodedPrivateKey = process.env.CONTROLTOWER_RECEIPT_PRIVATE_KEY_B64;
        if (!encodedPrivateKey) {
            throw new Error('Hosted receipt signing private key is not configured');
        }
        return {
            keyID: activeKeyID,
            privateKey: await importPKCS8(
                Buffer.from(encodedPrivateKey, 'base64').toString('utf8'),
                'RS256'
            ),
        };
    }

    const privateKeyPath = resolveKeyPath(activeKey.privateKeyPath);

    return {
        keyID: activeKeyID,
        privateKey: await importPKCS8(
            await readFile(privateKeyPath, 'utf8'),
            'RS256'
        )
    };
}

async function getPublicKey(keyID) {
    const entry = isPostgresPersistence()
        ? await getPostgresKeyRecord(keyID)
        : getKeyRecord(keyID);

    if (!entry) {
        throw new Error('Unknown or untrusted signing key ID');
    }

    if (entry.revoked) {
        throw new Error('Signing key has been revoked');
    }

    if (isPostgresPersistence()) {
        return importSPKI(entry.publicKeyPem, 'RS256');
    }

    const publicKeyPath = resolveKeyPath(entry.publicKeyPath);

    return importSPKI(
        await readFile(publicKeyPath, 'utf8'),
        'RS256'
    );
}

export async function issueAuthorizationReceipt({
    requestID,
    transactionHash,
    actionType,
    authorizationType = 'AUTOMATIC'
}) {
    if (!requestID || !transactionHash || !actionType) {
        throw new Error(
            'requestID, transactionHash and actionType are required'
        );
    }

    if (!/^[a-f0-9]{64}$/i.test(transactionHash)) {
        throw new Error('Invalid SHA-256 transaction hash');
    }

    if (!['AUTOMATIC', 'MANAGER_APPROVED'].includes(authorizationType)) {
        throw new Error('Invalid authorization type');
    }

    const { privateKey, keyID } = await getPrivateKey();
    const now = Math.floor(Date.now() / 1000);

    return new SignJWT({
        requestID,
        decision: 'AUTHORIZED',
        authorizationType,
        transactionHash,
        actionType
    })
        .setProtectedHeader({
            alg: 'RS256',
            typ: 'JWT',
            kid: keyID
        })
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setSubject('CONTROLTOWER_EXECUTION')
        .setJti(randomUUID())
        .setIssuedAt(now)
        .setExpirationTime(now + RECEIPT_LIFETIME_SECONDS)
        .sign(privateKey);
}

export async function verifyAuthorizationReceipt(token) {
    if (typeof token !== 'string' || !token.trim()) {
        throw new Error('Authorization receipt is required');
    }

    const untrustedHeader = decodeProtectedHeader(token);

    if (
        typeof untrustedHeader.kid !== 'string' ||
        !untrustedHeader.kid.trim()
    ) {
        throw new Error('Authorization receipt key ID is required');
    }

    const publicKey = await getPublicKey(untrustedHeader.kid);

    const { payload, protectedHeader } = await jwtVerify(
        token,
        publicKey,
        {
            algorithms: ['RS256'],
            issuer: ISSUER,
            audience: AUDIENCE,
            subject: 'CONTROLTOWER_EXECUTION',
            clockTolerance: 0
        }
    );

    const now = Math.floor(Date.now() / 1000);

    if (
        typeof payload.exp !== 'number' ||
        !Number.isFinite(payload.exp)
    ) {
        throw new Error(
            'Authorization receipt exp claim is required and must be numeric'
        );
    }

    if (
        typeof payload.iat !== 'number' ||
        !Number.isFinite(payload.iat)
    ) {
        throw new Error(
            'Authorization receipt iat claim is required and must be numeric'
        );
    }

    if (payload.exp <= payload.iat) {
        throw new Error(
            'Authorization receipt expiration must be later than issued-at time'
        );
    }

    if (payload.exp - payload.iat > RECEIPT_LIFETIME_SECONDS) {
        throw new Error(
            'Authorization receipt exceeds maximum lifetime of 120 seconds'
        );
    }

    if (payload.iat > now) {
        throw new Error(
            'Authorization receipt iat claim cannot be in the future'
        );
    }

    if (
        payload.decision !== 'AUTHORIZED' ||
        typeof payload.requestID !== 'string' ||
        !payload.requestID.trim() ||
        typeof payload.transactionHash !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(payload.transactionHash) ||
        typeof payload.actionType !== 'string' ||
        !payload.actionType.trim() ||
        typeof payload.jti !== 'string' ||
        !payload.jti.trim() ||
        !['AUTOMATIC', 'MANAGER_APPROVED'].includes(
            payload.authorizationType
        )
    ) {
        throw new Error('Authorization receipt claims are invalid');
    }

    return {
        valid: true,
        algorithm: protectedHeader.alg,
        keyID: protectedHeader.kid,
        requestID: payload.requestID,
        transactionHash: payload.transactionHash,
        actionType: payload.actionType,
        authorizationType: payload.authorizationType,
        jti: payload.jti,
        issuedAt: payload.iat,
        expiresAt: payload.exp
    };
}
