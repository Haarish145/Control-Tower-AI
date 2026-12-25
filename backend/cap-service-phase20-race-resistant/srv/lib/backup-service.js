import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
} from 'node:crypto';
import {
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';
import { DatabaseSync } from 'node:sqlite';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getUsbDeviceStatus as queryUsbDeviceStatus } from './usb-device-monitor.js';
import { getPostgresPool, isPostgresPersistence } from './postgres-persistence.js';
import { getNeonPitrStatus } from './neon-pitr-status.js';

const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAX_BACKUP_BYTES = 250 * 1024 * 1024;
const MAX_BACKUP_ARCHIVE_BYTES = 400 * 1024 * 1024;
const MAX_HOSTED_EXPORT_SOURCE_BYTES = 25 * 1024 * 1024;
const MAX_HOSTED_EXPORT_ARCHIVE_BYTES = 50 * 1024 * 1024;
const MAX_HOSTED_EXPORT_ROWS = 1_000_000;
const MAX_BACKUP_PREVIEW_UNCOMPRESSED_BYTES = 60 * 1024 * 1024;
const MAX_BACKUP_PREVIEW_BYTES = 512 * 1024;
const MAX_BACKUP_PREVIEW_ENTRY_BYTES = 8192;
const MAX_BACKUP_PREVIEW_ENTRIES = 2000;
const MAX_HOSTED_EXPORT_PREVIEW_UNCOMPRESSED_BYTES = 60 * 1024 * 1024;
const MAX_HOSTED_EXPORT_PREVIEW_BYTES = 512 * 1024;
const ARCHIVE_MAGIC = Buffer.from('CTBK2');
const ARCHIVE_SALT_BYTES = 16;
const ARCHIVE_NONCE_BYTES = 12;
const ARCHIVE_TAG_BYTES = 16;
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DAY_MS = 24 * 60 * 60 * 1000;

export class BackupServiceError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'BackupServiceError';
    this.status = status;
  }
}

function resolveConfiguredPath(value) {
  return path.isAbsolute(value) ? path.normalize(value) : path.resolve(BACKEND_ROOT, value);
}

export function getBackupConfigurationStatus(env = process.env) {
  const missing = [];
  if (!env.CONTROLTOWER_BACKUP_LOCAL_DIR?.trim()) missing.push('local backup folder');
  if (!env.CONTROLTOWER_BACKUP_USB_DIR?.trim()) missing.push('USB backup folder');
  if (
    env.CONTROLTOWER_BACKUP_LOCAL_DIR?.trim() &&
    env.CONTROLTOWER_BACKUP_USB_DIR?.trim() &&
    resolveConfiguredPath(env.CONTROLTOWER_BACKUP_LOCAL_DIR.trim()).toLowerCase() ===
      resolveConfiguredPath(env.CONTROLTOWER_BACKUP_USB_DIR.trim()).toLowerCase()
  ) {
    missing.push('different local and USB destination folders');
  }
  const password = env.CONTROLTOWER_BACKUP_PASSWORD;
  if (typeof password !== 'string' || password.trim().length < 16) {
    missing.push('backup password (at least 16 characters)');
  }
  const retentionDays = Number(env.CONTROLTOWER_BACKUP_RETENTION_DAYS);
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    missing.push('valid retention period (1-3650 days)');
  }

  return {
    configured: missing.length === 0,
    reason: missing.length
      ? `Encrypted backups are disabled: configure the ${missing.join(', ')} in the backend environment.`
      : 'Encrypted manual backups are configured. No scheduled task is enabled.',
  };
}

function getBackupConfiguration(env) {
  const status = getBackupConfigurationStatus(env);
  if (!status.configured) throw new BackupServiceError(503, status.reason);

  const localDirectory = resolveConfiguredPath(env.CONTROLTOWER_BACKUP_LOCAL_DIR.trim());
  const usbDirectory = resolveConfiguredPath(env.CONTROLTOWER_BACKUP_USB_DIR.trim());
  if (localDirectory.toLowerCase() === usbDirectory.toLowerCase()) {
    throw new BackupServiceError(400, 'Local and USB backup destinations must be different folders.');
  }
  return {
    password: env.CONTROLTOWER_BACKUP_PASSWORD,
    localDirectory,
    usbDirectory,
    retentionDays: Number(env.CONTROLTOWER_BACKUP_RETENTION_DAYS),
  };
}

function sqliteSnapshot(sourcePath, name, stagingDirectory) {
  if (!existsSync(sourcePath)) {
    throw new BackupServiceError(503, `Required backup source is missing: ${name}.`);
  }
  const snapshotPath = path.join(stagingDirectory, `${randomUUID()}.sqlite`);
  const escapedPath = snapshotPath.replace(/'/g, "''");
  const database = new DatabaseSync(sourcePath);
  try {
    database.exec('PRAGMA busy_timeout = 5000;');
    database.exec(`VACUUM INTO '${escapedPath}'`);
  } finally {
    database.close();
  }
  return {
    name,
    contents: readFileSync(snapshotPath),
  };
}

function resolveDatabasePath(value, fallback) {
  if (!value) return fallback;
  if (value.startsWith('file:')) {
    try {
      return fileURLToPath(value);
    } catch {
      throw new BackupServiceError(503, 'A configured SQLite backup source path is invalid.');
    }
  }
  return resolveConfiguredPath(value);
}

function collectJSONFiles(directory, namePrefix, matches) {
  if (!existsSync(directory)) return [];
  const files = [];
  for (const filename of readdirSync(directory)) {
    if (!matches.test(filename)) continue;
    const fullPath = path.join(directory, filename);
    if (!lstatSync(fullPath).isFile()) continue;
    files.push({
      name: `${namePrefix}/${filename}`,
      contents: readFileSync(fullPath),
    });
  }
  return files;
}

function collectBackupEntries(env, stagingDirectory) {
  const appDatabase = resolveDatabasePath(
    env.CDS_REQUIRES_DB_CREDENTIALS_URL,
    path.join(BACKEND_ROOT, 'db.sqlite')
  );
  const keyRegistry = resolveDatabasePath(
    env.CONTROLTOWER_KEY_DATABASE_PATH,
    path.join(BACKEND_ROOT, 'data', 'controltower-key-registry.sqlite')
  );
  const executionLedger = resolveDatabasePath(
    env.CONTROLTOWER_SAP_EXECUTION_LEDGER_PATH,
    path.join(BACKEND_ROOT, 'sap-execution-ledger.sqlite')
  );

  const entries = [
    sqliteSnapshot(appDatabase, 'application.sqlite', stagingDirectory),
    sqliteSnapshot(keyRegistry, 'signing-key-registry.sqlite', stagingDirectory),
  ];
  if (existsSync(executionLedger)) {
    entries.push(sqliteSnapshot(executionLedger, 'execution-ledger.sqlite', stagingDirectory));
  }

  const reportDirectory = env.CONTROLTOWER_SECURITY_REPORT_DIRECTORY
    ? path.resolve(env.CONTROLTOWER_SECURITY_REPORT_DIRECTORY)
    : path.join(BACKEND_ROOT, 'reports', 'security-monitor');
  const checkpointDirectory = env.CONTROLTOWER_AUDIT_CHECKPOINT_DIRECTORY
    ? path.resolve(env.CONTROLTOWER_AUDIT_CHECKPOINT_DIRECTORY)
    : 'D:\\ControlTower-Audit-Checkpoints';
  entries.push(
    ...collectJSONFiles(reportDirectory, 'security-monitor', /^security-report-[0-9]+\.json$/),
    ...collectJSONFiles(path.join(reportDirectory, 'alerts'), 'security-monitor/alerts', /^alert-(?:state\.json|history\.jsonl)$/),
    ...collectJSONFiles(checkpointDirectory, 'audit-checkpoints', /^audit-checkpoint-[0-9]+\.json$/)
  );

  const totalBytes = entries.reduce((sum, entry) => sum + entry.contents.length, 0);
  if (totalBytes > MAX_BACKUP_BYTES) {
    throw new BackupServiceError(
      413,
      `Backup sources exceed the configured ${MAX_BACKUP_BYTES / (1024 * 1024)} MB safety limit.`
    );
  }
  return entries;
}

function deriveArchiveKey(password, salt) {
  return scryptSync(password, salt, 32, SCRYPT_OPTIONS);
}

function encryptEntries(entries, password, createdAt) {
  const manifest = {
    format: 'CONTROLTOWER_ENCRYPTED_BACKUP_V2',
    createdAt,
    entries: entries.map(entry => ({
      name: entry.name,
      size: entry.contents.length,
      sha256: createHash('sha256').update(entry.contents).digest('hex'),
      data: entry.contents.toString('base64'),
    })),
  };
  const compressed = gzipSync(Buffer.from(JSON.stringify(manifest), 'utf8'));
  const salt = randomBytes(ARCHIVE_SALT_BYTES);
  const key = deriveArchiveKey(password, salt);
  const nonce = randomBytes(ARCHIVE_NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  try {
    const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
    return Buffer.concat([ARCHIVE_MAGIC, salt, nonce, cipher.getAuthTag(), encrypted]);
  } finally {
    key.fill(0);
  }
}

export function verifyEncryptedBackupArchive(
  archive,
  password,
  { maxUncompressedBytes = 375 * 1024 * 1024 } = {}
) {
  if (
    !Number.isSafeInteger(maxUncompressedBytes) ||
    maxUncompressedBytes < 1 ||
    maxUncompressedBytes > 375 * 1024 * 1024
  ) {
    throw new RangeError('Encrypted backup verification size limit is invalid.');
  }
  const headerLength =
    ARCHIVE_MAGIC.length + ARCHIVE_SALT_BYTES + ARCHIVE_NONCE_BYTES + ARCHIVE_TAG_BYTES;
  if (
    !Buffer.isBuffer(archive) ||
    archive.length < headerLength ||
    archive.length > MAX_BACKUP_ARCHIVE_BYTES
  ) {
    throw new Error('Encrypted backup archive is incomplete.');
  }
  if (!archive.subarray(0, ARCHIVE_MAGIC.length).equals(ARCHIVE_MAGIC)) {
    throw new Error('Encrypted backup archive format is invalid.');
  }
  if (typeof password !== 'string' || password.trim().length < 16) {
    throw new Error('A valid backup password is required.');
  }

  const saltStart = ARCHIVE_MAGIC.length;
  const nonceStart = saltStart + ARCHIVE_SALT_BYTES;
  const tagStart = nonceStart + ARCHIVE_NONCE_BYTES;
  const ciphertextStart = tagStart + 16;
  const key = deriveArchiveKey(password, archive.subarray(saltStart, nonceStart));
  let manifest;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      archive.subarray(nonceStart, tagStart)
    );
    decipher.setAuthTag(archive.subarray(tagStart, ciphertextStart));
    const compressed = Buffer.concat([
      decipher.update(archive.subarray(ciphertextStart)),
      decipher.final(),
    ]);
    manifest = JSON.parse(
      gunzipSync(compressed, { maxOutputLength: maxUncompressedBytes }).toString('utf8')
    );
  } catch (error) {
    if (error.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new BackupServiceError(
        413,
        'Backup contents exceed the safe preview size. Use the recovery command to extract the archive.'
      );
    }
    throw new Error('Backup password is incorrect or the archive is damaged.');
  } finally {
    key.fill(0);
  }
  if (
    manifest.format !== 'CONTROLTOWER_ENCRYPTED_BACKUP_V2' ||
    !Array.isArray(manifest.entries) ||
    manifest.entries.length === 0
  ) {
    throw new Error('Encrypted backup manifest is invalid.');
  }

  for (const entry of manifest.entries) {
    const contents = Buffer.from(entry.data, 'base64');
    const pathParts = typeof entry.name === 'string' ? entry.name.split('/') : [];
    if (
      typeof entry.name !== 'string' ||
      pathParts.length === 0 ||
      pathParts.some(part => !/^[A-Za-z0-9._-]+$/.test(part) || part === '.' || part === '..') ||
      contents.length !== entry.size ||
      createHash('sha256').update(contents).digest('hex') !== entry.sha256
    ) {
      throw new Error('Encrypted backup entry integrity verification failed.');
    }
  }
  return manifest;
}

function previewBackupEntries(entries, maxPreviewBytes = MAX_BACKUP_PREVIEW_BYTES) {
  if (entries.length > MAX_BACKUP_PREVIEW_ENTRIES) {
    throw new BackupServiceError(
      413,
      `Backup contains more than ${MAX_BACKUP_PREVIEW_ENTRIES} files; use the recovery command to extract it.`
    );
  }

  let previewBytesRemaining = maxPreviewBytes;
  const previews = entries.map(({ name, contents }) => {
    if (typeof name !== 'string' || name.length > 512) {
      throw new BackupServiceError(413, 'Backup entry names exceed the safe preview limit.')
    }
    const sqliteHeader = Buffer.from('SQLite format 3\u0000', 'binary');
    if (contents.subarray(0, sqliteHeader.length).equals(sqliteHeader)) {
      return {
        name,
        sizeBytes: contents.length,
        kind: 'SQLITE',
        preview: '',
        previewTruncated: false,
      };
    }

    if (!/\.(?:csv|json|jsonl|log|md|txt)$/i.test(name)) {
      return {
        name,
        sizeBytes: contents.length,
        kind: 'BINARY',
        preview: '',
        previewTruncated: false,
      };
    }

    const previewLength = Math.min(
      contents.length,
      MAX_BACKUP_PREVIEW_ENTRY_BYTES,
      previewBytesRemaining
    );
    let preview = contents.subarray(0, previewLength).toString('utf8');
    if (previewLength < contents.length && /\.jsonl$/i.test(name)) {
      const lastNewline = preview.lastIndexOf('\n');
      if (lastNewline >= 0) preview = preview.slice(0, lastNewline + 1);
    }
    previewBytesRemaining -= Buffer.byteLength(preview, 'utf8');
    return {
      name,
      sizeBytes: contents.length,
      kind: 'TEXT',
      preview,
      previewTruncated: Buffer.byteLength(preview, 'utf8') < contents.length,
    };
  });

  return previews;
}

export function previewEncryptedBackupArchive(archive, password) {
  const manifest = verifyEncryptedBackupArchive(archive, password, {
    maxUncompressedBytes: MAX_BACKUP_PREVIEW_UNCOMPRESSED_BYTES,
  });
  const entries = manifest.entries.map(entry => ({
    name: entry.name,
    contents: Buffer.from(entry.data, 'base64'),
  }));
  return {
    generatedAt: manifest.createdAt,
    entries: previewBackupEntries(entries),
  };
}

export async function previewPasswordProtectedZipArchive(archive, password) {
  if (
    !Buffer.isBuffer(archive) ||
    archive.length < 22 ||
    archive.length > MAX_HOSTED_EXPORT_ARCHIVE_BYTES
  ) {
    throw new Error('Encrypted ZIP backup is incomplete or exceeds the preview size limit.');
  }
  if (typeof password !== 'string' || password.trim().length < 16) {
    throw new Error('A valid backup password is required.');
  }

  const reader = new ZipReader(new Uint8ArrayReader(archive));
  try {
    const zipEntries = await reader.getEntries();
    if (zipEntries.length === 0) {
      throw new Error('Encrypted ZIP backup has no files.');
    }
    if (zipEntries.length > MAX_BACKUP_PREVIEW_ENTRIES) {
      throw new BackupServiceError(
        413,
        `Backup contains more than ${MAX_BACKUP_PREVIEW_ENTRIES} files; use 7-Zip to extract it.`
      );
    }
    let uncompressedBytes = 0;
    for (const entry of zipEntries) {
      const pathParts =
        typeof entry.filename === 'string' ? entry.filename.split('/') : [];
      if (
        entry.directory ||
        entry.encrypted !== true ||
        pathParts.length === 0 ||
        pathParts.some(part =>
          !/^[A-Za-z0-9._-]+$/.test(part) || part === '.' || part === '..'
        ) ||
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0
      ) {
        throw new Error('Encrypted ZIP backup contains invalid entry metadata.');
      }
      uncompressedBytes += entry.uncompressedSize;
      if (uncompressedBytes > MAX_HOSTED_EXPORT_PREVIEW_UNCOMPRESSED_BYTES) {
        throw new BackupServiceError(
          413,
          'ZIP backup contents exceed the safe preview size. Extract the archive with 7-Zip instead.'
        );
      }
    }

    const entries = [];
    for (const entry of zipEntries) {
      const contents = await entry.getData(new Uint8ArrayWriter(), { password });
      if (contents.length !== entry.uncompressedSize) {
        throw new Error('Encrypted ZIP backup entry size verification failed.');
      }
      entries.push({ name: entry.filename, contents: Buffer.from(contents) });
    }

    return {
      generatedAt: null,
      entries: previewBackupEntries(entries, MAX_HOSTED_EXPORT_PREVIEW_BYTES),
    };
  } catch (error) {
    if (error instanceof BackupServiceError) throw error;
    throw new Error('Backup password is incorrect or the ZIP archive is damaged.');
  } finally {
    await reader.close();
  }
}

export async function previewBackupArchive(archive, password, filename) {
  if (typeof filename === 'string' && filename.toLowerCase().endsWith('.zip')) {
    return previewPasswordProtectedZipArchive(archive, password);
  }
  return previewEncryptedBackupArchive(archive, password);
}

async function createPasswordProtectedZip(entries, password) {
  const writer = new ZipWriter(new Uint8ArrayWriter());
  try {
    for (const entry of entries) {
      await writer.add(entry.name, new Uint8ArrayReader(entry.contents), {
        password,
        encryptionStrength: 3,
      });
    }
    return Buffer.from(await writer.close());
  } catch (error) {
    await writer.close().catch(() => {});
    throw new BackupServiceError(500, `Password-protected ZIP creation failed: ${error.message}`);
  }
}

export async function createHostedBackupExport({
  env = process.env,
  now = () => new Date(),
  pool,
  postgresMode = isPostgresPersistence,
} = {}) {
  if (!postgresMode()) {
    throw new BackupServiceError(409, 'Hosted database exports require PostgreSQL persistence.');
  }
  const password = env.CONTROLTOWER_BACKUP_PASSWORD;
  if (typeof password !== 'string' || password.trim().length < 16) {
    throw new BackupServiceError(
      503,
      'Hosted encrypted exports are disabled: configure CONTROLTOWER_BACKUP_PASSWORD with at least 16 characters.'
    );
  }

  const generatedAt = now();
  if (!(generatedAt instanceof Date) || !Number.isFinite(generatedAt.getTime())) {
    throw new BackupServiceError(500, 'Backup generation time is invalid.');
  }

  const client = await (pool ?? getPostgresPool()).connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    transactionStarted = true;

    const tableResult = await client.query(
      `SELECT n.nspname AS table_schema, c.relname AS table_name
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = current_schema()
         AND c.relkind IN ('r', 'p')
         AND NOT c.relispartition
       ORDER BY n.nspname, c.relname`
    );
    if (!Array.isArray(tableResult.rows) || tableResult.rows.length === 0) {
      throw new BackupServiceError(503, 'No application database tables were available for export.');
    }

    const sizeResult = await client.query(
      `SELECT COALESCE(SUM(pg_total_relation_size(c.oid)), 0)::text AS total_bytes
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p')`
    );
    const totalDatabaseBytes = Number(sizeResult.rows?.[0]?.total_bytes);
    if (!Number.isSafeInteger(totalDatabaseBytes) || totalDatabaseBytes < 0) {
      throw new BackupServiceError(503, 'Application database size could not be verified.');
    }
    if (totalDatabaseBytes > MAX_HOSTED_EXPORT_SOURCE_BYTES) {
      throw new BackupServiceError(
        413,
        `Hosted database exceeds the ${MAX_HOSTED_EXPORT_SOURCE_BYTES / (1024 * 1024)} MB export safety limit.`
      );
    }

    const entries = [];
    const tables = [];
    let capturedBytes = 0;
    let capturedRows = 0;
    for (let tableIndex = 0; tableIndex < tableResult.rows.length; tableIndex += 1) {
      const { table_schema: schema, table_name: table } = tableResult.rows[tableIndex];
      if (typeof schema !== 'string' || typeof table !== 'string') {
        throw new BackupServiceError(503, 'Database returned invalid table metadata.');
      }
      const qualifiedTable =
        `"${schema.replaceAll('"', '""')}"."${table.replaceAll('"', '""')}"`;
      const chunks = [];
      let rowCount = 0;
      let offset = 0;
      while (true) {
        const page = await client.query(
          `SELECT to_jsonb(source)::text AS row_json
           FROM ${qualifiedTable} AS source
             ORDER BY source.tableoid, source.ctid
           LIMIT $1 OFFSET $2`,
          [2000, offset]
        );
        if (!Array.isArray(page.rows) || page.rows.length === 0) break;
        const lines = [];
        for (const row of page.rows) {
          if (typeof row.row_json !== 'string') {
            throw new BackupServiceError(503, 'Database returned an invalid snapshot row.');
          }
          lines.push(row.row_json);
          capturedBytes += Buffer.byteLength(row.row_json, 'utf8') + 1;
          capturedRows += 1;
          if (capturedBytes > MAX_HOSTED_EXPORT_SOURCE_BYTES) {
            throw new BackupServiceError(
              413,
              `Hosted database export exceeds the ${MAX_HOSTED_EXPORT_SOURCE_BYTES / (1024 * 1024)} MB safety limit.`
            );
          }
          if (capturedRows > MAX_HOSTED_EXPORT_ROWS) {
            throw new BackupServiceError(
              413,
              `Hosted database export exceeds the ${MAX_HOSTED_EXPORT_ROWS.toLocaleString()} row safety limit.`
            );
          }
        }
        chunks.push(Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
        rowCount += page.rows.length;
        offset += page.rows.length;
      }

      const entryName = `postgres/table-${String(tableIndex + 1).padStart(6, '0')}.jsonl`;
      entries.push({ name: entryName, contents: Buffer.concat(chunks) });
      tables.push({ schema, table, entry: entryName, rowCount });
    }

    const snapshotManifest = Buffer.from(
      `${JSON.stringify({
        format: 'CONTROLTOWER_POSTGRES_JSONL_V1',
        generatedAt: generatedAt.toISOString(),
        tables,
      })}\n`,
      'utf8'
    );
    entries.unshift({ name: 'postgres-export-manifest.json', contents: snapshotManifest });

    const archive = await createPasswordProtectedZip(entries, password);
    if (archive.length > MAX_HOSTED_EXPORT_ARCHIVE_BYTES) {
      throw new BackupServiceError(
        413,
        `Password-protected hosted ZIP exceeds the ${MAX_HOSTED_EXPORT_ARCHIVE_BYTES / (1024 * 1024)} MB archive safety limit.`
      );
    }

    const timestamp = generatedAt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const uniqueSuffix = randomBytes(4).readUInt32BE(0);
    return {
      generatedAt: generatedAt.toISOString(),
      filename: `controltower-backup-${timestamp}-${uniqueSuffix}.zip`,
      sha256: createHash('sha256').update(archive).digest('hex'),
      sizeBytes: archive.length,
      archiveBase64: archive.toString('base64'),
    };
  } finally {
    if (transactionStarted) {
      await client.query('ROLLBACK');
    }
    client.release();
  }
}

export function recoverEncryptedBackupArchive(archive, password, outputDirectory) {
  const manifest = verifyEncryptedBackupArchive(archive, password);
  if (typeof outputDirectory !== 'string' || outputDirectory.trim() === '') {
    throw new Error('Choose a new recovery destination folder path.');
  }
  const destination = path.resolve(outputDirectory);
  if (existsSync(destination)) {
    throw new Error('Recovery destination already exists; choose a new, empty folder path.');
  }
  const parentDirectory = path.dirname(destination);
  if (!existsSync(parentDirectory) || !statSync(parentDirectory).isDirectory()) {
    throw new Error('Recovery destination parent folder must already exist.');
  }

  const stagingDirectory = mkdtempSync(path.join(parentDirectory, '.controltower-recovery-'));
  try {
    for (const entry of manifest.entries) {
      const contents = Buffer.from(entry.data, 'base64');
      const entryPath = path.resolve(stagingDirectory, ...entry.name.split('/'));
      const relativePath = path.relative(stagingDirectory, entryPath);
      if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
        throw new Error('Encrypted backup contains an unsafe recovery path.');
      }
      mkdirSync(path.dirname(entryPath), { recursive: true });
      writeFileSync(entryPath, contents, { flag: 'wx' });
    }
    renameSync(stagingDirectory, destination);
    return { directory: destination, entries: manifest.entries.length };
  } finally {
    if (existsSync(stagingDirectory)) rmSync(stagingDirectory, { recursive: true, force: true });
  }
}

function writeVerifiedArchive(directory, filename, archive, password) {
  mkdirSync(directory, { recursive: true });
  const destination = path.resolve(directory, filename);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, archive, { flag: 'wx' });
    renameSync(temporary, destination);
    try {
      verifyEncryptedBackupArchive(readFileSync(destination), password);
    } catch (error) {
      rmSync(destination, { force: true });
      throw error;
    }
    return destination;
  } finally {
    if (existsSync(temporary)) rmSync(temporary, { force: true });
  }
}

export async function requestUsbArchiveCopy({
  filename,
  archive,
  env,
  retentionBefore = null,
  retentionCandidates = [],
}) {
  const requestDirectory = env.CONTROLTOWER_BACKUP_USB_REQUEST_DIRECTORY;
  if (!requestDirectory) {
    throw new Error('Windows host USB copy handoff is not configured.');
  }
  if (!/^controltower-backup-[0-9]{8}T[0-9]{6}Z(?:-[0-9]+)?\.ctbak$/.test(filename)) {
    throw new Error('USB backup archive filename is invalid.');
  }

  mkdirSync(requestDirectory, { recursive: true });
  const requestID = randomUUID();
  const requestPath = path.join(requestDirectory, `request-${requestID}.json`);
  const resultPath = path.join(requestDirectory, `result-${requestID}.json`);
  const temporaryPath = `${requestPath}.${randomUUID()}.tmp`;
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const request = {
    schemaVersion: 1,
    requestID,
    filename,
    sha256,
    retentionBefore,
    retentionCandidates,
  };

  try {
    writeFileSync(temporaryPath, `${JSON.stringify(request)}\n`, { flag: 'wx' });
    renameSync(temporaryPath, requestPath);

    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (existsSync(resultPath)) {
        const result = JSON.parse(readFileSync(resultPath, 'utf8'));
        if (
          result.schemaVersion !== 1 ||
          result.requestID !== requestID ||
          result.filename !== filename ||
          result.sha256 !== sha256
        ) {
          throw new Error('Windows host returned an invalid USB copy confirmation.');
        }
        if (!['PASS', 'SKIPPED'].includes(result.status)) {
          throw new Error(result.detail || 'Windows host could not verify the USB archive copy.');
        }
        return result;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }

    throw new Error('Windows host did not confirm the USB archive copy before the timeout.');
  } finally {
    for (const temporaryFile of [temporaryPath, requestPath, resultPath]) {
      if (existsSync(temporaryFile)) unlinkSync(temporaryFile);
    }
  }
}

async function copyUsbArchive({
  directory,
  filename,
  archive,
  password,
  env,
  now,
  retentionDays,
  retentionCandidates,
}) {
  if (process.platform === 'win32') {
    writeVerifiedArchive(directory, filename, archive, password);
    applyRetention(directory, retentionDays, now, password);
    return;
  }

  const retentionBefore = new Date(
    now.getTime() - retentionDays * DAY_MS
  ).toISOString();
  return requestUsbArchiveCopy({
    filename,
    archive,
    env,
    retentionBefore,
    retentionCandidates,
  });
}

function applyRetention(directory, retentionDays, now, password) {
  const expiresBefore = now.getTime() - retentionDays * DAY_MS;
  let removed = 0;
  let retainedUnverified = 0;
  const removedArchives = [];
  for (const filename of readdirSync(directory)) {
    if (!/^controltower-backup-[0-9]{8}T[0-9]{6}Z(?:-[0-9]+)?\.ctbak$/.test(filename)) continue;
    const fullPath = path.join(directory, filename);
    const stat = lstatSync(fullPath);
    if (stat.isFile() && stat.mtimeMs < expiresBefore) {
      try {
        const archive = readFileSync(fullPath);
        verifyEncryptedBackupArchive(archive, password);
        const sha256 = createHash('sha256').update(archive).digest('hex');
        removedArchives.push({ filename, sha256 });
      } catch {
        retainedUnverified += 1;
        continue;
      }
      rmSync(fullPath);
      removed += 1;
    }
  }
  return { removed, retainedUnverified, removedArchives };
}

function createBackupFilename(date, directory) {
  const timestamp = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const base = `controltower-backup-${timestamp}`;
  let filename = `${base}.ctbak`;
  let suffix = 1;
  while (existsSync(path.join(directory, filename))) {
    filename = `${base}-${suffix}.ctbak`;
    suffix += 1;
  }
  return filename;
}

function getBackupStatusFile(env) {
  const directory = env.CONTROLTOWER_BACKUP_REPORT_DIRECTORY
    ? path.resolve(env.CONTROLTOWER_BACKUP_REPORT_DIRECTORY)
    : path.join(BACKEND_ROOT, 'reports', 'backup-recovery');
  return path.join(directory, 'backup-state.json');
}

function saveBackupStatus(status, env) {
  const statusFile = getBackupStatusFile(env);
  mkdirSync(path.dirname(statusFile), { recursive: true });
  const temporary = `${statusFile}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(status, null, 2)}\n`, { flag: 'wx' });
    renameSync(temporary, statusFile);
  } finally {
    if (existsSync(temporary)) rmSync(temporary, { force: true });
  }
}

export function getBackupStatus(env = process.env) {
  const configuration = getBackupConfigurationStatus(env);
  const statusFile = getBackupStatusFile(env);
  if (!existsSync(statusFile)) {
    return {
      available: false,
      configured: configuration.configured,
      configurationReason: configuration.reason,
      generatedAt: null,
      overallStatus: 'NOT_RUN',
      localArchive: null,
      usbArchive: null,
      checks: [],
    };
  }
  const saved = JSON.parse(readFileSync(statusFile, 'utf8'));
  return {
    ...saved,
    available: true,
    configured: configuration.configured,
    configurationReason: configuration.reason,
  };
}

export async function getBackupStatusAsync(env = process.env) {
  if (!isPostgresPersistence()) return getBackupStatus(env);

  const providerRecovery = await getNeonPitrStatus({ env });
  const configured =
    typeof env.CONTROLTOWER_BACKUP_PASSWORD === 'string' &&
    env.CONTROLTOWER_BACKUP_PASSWORD.trim().length >= 16;
  const configurationReason = configured
    ? 'Hosted encrypted exports are configured. Run an Administrator export while the local companion and USB drive are connected.'
    : 'Set CONTROLTOWER_BACKUP_PASSWORD in the hosted service environment (at least 16 characters) to enable encrypted application and audit exports.';
  const providerCheck = {
    name: 'NEON_POINT_IN_TIME_RECOVERY',
    status: providerRecovery.available ? 'PASS' : 'NOT_VERIFIED',
    detail: providerRecovery.detail,
  };
  const exportCheck = {
    name: 'BACKUP_HOSTED_DATABASE',
    status: configured ? 'READY' : 'NOT_CONFIGURED',
    detail: configured
      ? 'Hosted PostgreSQL export is enabled; local Downloads and USB verification are performed by the Windows companion.'
      : configurationReason,
  };
  return {
    available: true,
    configured,
    configurationReason,
    generatedAt: null,
    overallStatus: configured ? 'NOT_RUN' : 'NOT_CONFIGURED',
    localArchive: null,
    usbArchive: null,
    providerRecovery,
    checks: [exportCheck, providerCheck],
  };
}

export async function createVerifiedBackups({
  env = process.env,
  now = () => new Date(),
  getUsbDeviceStatus = queryUsbDeviceStatus,
  copyUsbArchive: copyUsbArchiveFn = copyUsbArchive,
} = {}) {
  if (isPostgresPersistence()) {
    throw new BackupServiceError(
      503,
      'Local and USB backup archives are unavailable in hosted PostgreSQL mode; use the configured database provider backup and recovery workflow.'
    );
  }

  const configuration = getBackupConfiguration(env);
  const startedAt = now();
  const stagingDirectory = os.tmpdir();
  const temporarySnapshotDirectory = mkdtempSync(
    path.join(stagingDirectory, 'controltower-backup-')
  );

  try {
    const entries = collectBackupEntries(env, temporarySnapshotDirectory);
    const archive = encryptEntries(entries, configuration.password, startedAt.toISOString());
    const localFilename = createBackupFilename(startedAt, configuration.localDirectory);
    const checks = [];
    let localArchive = null;
    let usbArchive = null;
    let localRetention = { removedArchives: [] };

    try {
      writeVerifiedArchive(
        configuration.localDirectory,
        localFilename,
        archive,
        configuration.password
      );
      localArchive = localFilename;
      localRetention = applyRetention(
        configuration.localDirectory,
        configuration.retentionDays,
        startedAt,
        configuration.password
      );
      checks.push({
        name: 'LOCAL_ENCRYPTED_ARCHIVE',
        status: 'PASS',
        detail: `Encrypted archive created and verified. ${localRetention.removed} expired archive(s) removed; ${localRetention.retainedUnverified} unverified or differently keyed archive(s) retained.`,
      });
    } catch (error) {
      checks.push({
        name: 'LOCAL_ENCRYPTED_ARCHIVE',
        status: 'FAIL',
        detail: `Local archive creation or verification failed: ${error.message}`,
      });
    }

    let usbStatus;
    try {
      usbStatus = await getUsbDeviceStatus();
    } catch (error) {
      checks.push({
        name: 'USB_BACKUP',
        status: 'SKIPPED',
        detail: `USB connection could not be verified (${error.message}). The local archive was saved; no USB copy was attempted.`,
      });
    }
    if (usbStatus) {
      const eDriveDetected =
        usbStatus.status === 'CONNECTED' &&
        usbStatus.devices.some(device => device.drive === 'E:');
      if (!eDriveDetected) {
        const detectionDetail = usbStatus.status === 'UNAVAILABLE'
          ? usbStatus.detail || 'USB connection status is unavailable.'
          : `Drive E: was not detected${usbStatus.devices.length
            ? ` (detected: ${usbStatus.devices.map(device => device.drive).join(', ')})`
            : ''}.`;
        checks.push({
          name: 'USB_BACKUP',
          status: 'SKIPPED',
          detail: `${detectionDetail} The local archive was saved; no USB copy was attempted.`,
        });
      } else {
        try {
          if (!localArchive) {
            throw new Error('Local archive was not saved; USB handoff cannot proceed.');
          }
          const copyResult = await copyUsbArchiveFn({
            directory: configuration.usbDirectory,
            filename: localFilename,
            archive,
            password: configuration.password,
            env,
            now: startedAt,
            retentionDays: configuration.retentionDays,
            retentionCandidates: localRetention.removedArchives,
          });
          if (copyResult?.status === 'SKIPPED') {
            checks.push({
              name: 'USB_BACKUP',
              status: 'SKIPPED',
              detail: copyResult.detail || 'USB was disconnected before the Windows host could copy the archive.',
            });
          } else {
            usbArchive = localFilename;
            checks.push({
              name: 'USB_BACKUP',
              status: 'PASS',
              detail: copyResult?.detail || 'Encrypted archive copied to E:\\CONTROLTOWER-BACKUPS and verified by the Windows host.',
            });
          }
        } catch (error) {
          checks.push({
            name: 'USB_BACKUP',
            status: 'FAIL',
            detail: `USB archive creation or verification failed: ${error.message}`,
          });
        }
      }
    }

    checks.push({
      name: 'BACKUP_SNAPSHOT',
      status: 'PASS',
      detail: `${entries.length} actual database and audit/report file(s) captured and encrypted.`,
    });
    checks.push({
      name: 'SCHEDULED_TASK',
      status: 'NOT_CONFIGURED',
      detail: 'Manual-only backups selected; no scheduled task was created.',
    });
    const failed = checks.filter(check => check.status === 'FAIL').length;
    const status = {
      generatedAt: startedAt.toISOString(),
      overallStatus: failed === 0 ? 'HEALTHY' : 'ALERT',
      localArchive,
      usbArchive,
      retentionDays: configuration.retentionDays,
      checks,
    };
    saveBackupStatus(status, env);
    return status;
  } finally {
    rmSync(temporarySnapshotDirectory, { recursive: true, force: true });
  }
}
