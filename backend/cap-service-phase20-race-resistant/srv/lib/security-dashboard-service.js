
import { DatabaseSync } from 'node:sqlite';
import {
  existsSync,
  readFileSync,
  readdirSync
} from 'node:fs';
import path from 'node:path';
import { getUsbDeviceStatus } from './usb-device-monitor.js';
import { getBackupStatusAsync } from './backup-service.js';
import { getAuditCheckpointData } from './audit-checkpoint-service.js';
import { getPostgresPool, isPostgresPersistence } from './postgres-persistence.js';

const ROOT = process.cwd();

const REPORT_DIR = process.env.CONTROLTOWER_SECURITY_REPORT_DIRECTORY
  ? path.resolve(process.env.CONTROLTOWER_SECURITY_REPORT_DIRECTORY)
  : path.join(ROOT, 'reports', 'security-monitor');
const ALERT_DIR = path.join(REPORT_DIR, 'alerts');
const REGISTRY_DB = process.env.CONTROLTOWER_KEY_DATABASE_PATH
  ? path.resolve(process.env.CONTROLTOWER_KEY_DATABASE_PATH)
  : path.join(ROOT, 'data', 'controltower-key-registry.sqlite');

function readJSON(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function latestFile(directory, pattern) {
  if (!existsSync(directory)) return null;

  return readdirSync(directory)
    .filter(name => pattern.test(name))
    .map(name => ({
      name,
      time: Number(name.match(/[0-9]+/)[0])
    }))
    .sort((a, b) => b.time - a.time)[0]?.name ?? null;
}

async function getSecurityReport() {
  if (isPostgresPersistence()) {
    const result = await getPostgresPool().query(
      `SELECT filename, report_json
       FROM controltower_security_reports
       ORDER BY generated_at DESC, id DESC
       LIMIT 1`,
    );
    if (!result.rowCount) return null;
    const report = result.rows[0].report_json;
    return {
      filename: result.rows[0].filename,
      generatedAt: report.generatedAt,
      overallStatus: report.overallStatus,
      passed: Number(report.passed) || 0,
      failed: Number(report.failed) || 0,
      total: Number(report.total) || 0,
      checks: Array.isArray(report.checks)
        ? report.checks.map(check => ({
            name: String(check.name ?? ''),
            status: check.status === 'PASS' ? 'PASS' : 'FAIL',
            detail: String(check.detail ?? '').slice(0, 250)
          }))
        : []
    };
  }

  const filename = latestFile(
    REPORT_DIR,
    /^security-report-[0-9]+\.json$/
  );

  if (!filename) return null;

  const report = readJSON(path.join(REPORT_DIR, filename));

  return {
    filename,
    generatedAt: report.generatedAt,
    overallStatus: report.overallStatus,
    passed: Number(report.passed) || 0,
    failed: Number(report.failed) || 0,
    total: Number(report.total) || 0,
    checks: Array.isArray(report.checks)
      ? report.checks.map(check => ({
          name: String(check.name ?? ''),
          status: check.status === 'PASS' ? 'PASS' : 'FAIL',
          detail: String(check.detail ?? '').slice(0, 250)
        }))
      : []
  };
}

async function getAlertData() {
  if (isPostgresPersistence()) {
    const pool = getPostgresPool();
    const [stateResult, historyResult] = await Promise.all([
      pool.query(
        'SELECT state_json FROM controltower_security_alert_state WHERE singleton_id = 1',
      ),
      pool.query(
        `SELECT event_json
         FROM controltower_security_alert_history
         ORDER BY event_time DESC, id DESC
         LIMIT 50`,
      ),
    ]);
    const rawState = stateResult.rows[0]?.state_json ?? null;
    const state = rawState
      ? {
          updatedAt: rawState.updatedAt ?? null,
          status: rawState.status ?? 'UNKNOWN',
          failedChecks: Array.isArray(rawState.failedChecks)
            ? rawState.failedChecks.map(String)
            : [],
          lastReport: rawState.lastReport ?? null
        }
      : null;
    const history = historyResult.rows
      .map(row => row.event_json)
      .reverse()
      .map(event => ({
        eventTime: event.eventTime ?? null,
        eventType: event.eventType ?? 'UNKNOWN',
        status: event.status ?? 'UNKNOWN',
        failedChecks: Array.isArray(event.failedChecks)
          ? event.failedChecks.map(String)
          : [],
        monitorReport: event.monitorReport ?? null
      }));
    return { state, history };
  }

  const statePath = path.join(ALERT_DIR, 'alert-state.json');
  const historyPath = path.join(ALERT_DIR, 'alert-history.jsonl');

  let state = null;
  let history = [];

  if (existsSync(statePath)) {
    const raw = readJSON(statePath);

    state = {
      updatedAt: raw.updatedAt ?? null,
      status: raw.status ?? 'UNKNOWN',
      failedChecks: Array.isArray(raw.failedChecks)
        ? raw.failedChecks.map(String)
        : [],
      lastReport: raw.lastReport ?? null
    };
  }

  if (existsSync(historyPath)) {
    history = readFileSync(historyPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-50)
      .map(line => {
        try {
          const event = JSON.parse(line);

          return {
            eventTime: event.eventTime ?? null,
            eventType: event.eventType ?? 'UNKNOWN',
            status: event.status ?? 'UNKNOWN',
            failedChecks: Array.isArray(event.failedChecks)
              ? event.failedChecks.map(String)
              : [],
            monitorReport: event.monitorReport ?? null
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  return { state, history };
}

async function getKeyData() {
  if (isPostgresPersistence()) {
    const pool = getPostgresPool();
    const [activeSetting, registry] = await Promise.all([
      pool.query(
        'SELECT setting_value FROM controltower_registry_settings WHERE setting_key = $1',
        ['activeSigningKeyID'],
      ),
      pool.query(
        `SELECT key_id, revoked, created_at, revoked_at
         FROM controltower_signing_keys
         ORDER BY created_at`,
      ),
    ]);
    const activeKeyID = activeSetting.rows[0]?.setting_value ?? null;
    return {
      available: registry.rows.length > 0,
      activeKeyID,
      keys: registry.rows.map(key => ({
        keyID: key.key_id,
        status: key.revoked ? 'REVOKED' :
          key.key_id === activeKeyID ? 'ACTIVE' : 'VERIFY_ONLY',
        createdAt: key.created_at ?? null,
        revokedAt: key.revoked_at ?? null,
      })),
    };
  }

  if (!existsSync(REGISTRY_DB)) {
    return { available: false, activeKeyID: null, keys: [] };
  }

  const db = new DatabaseSync(REGISTRY_DB, { readOnly: true });

  try {
    const activeKeyID = db.prepare(
      'SELECT settingValue FROM RegistrySettings WHERE settingKey = ?'
    ).get('activeSigningKeyID')?.settingValue ?? null;

    const keys = db.prepare(
      'SELECT keyID, revoked, createdAt, revokedAt FROM SigningKeys ORDER BY createdAt'
    ).all();

    return {
      available: true,
      activeKeyID,
      keys: keys.map(key => ({
        keyID: key.keyID,
        status: key.revoked === 1 ? 'REVOKED' :
          key.keyID === activeKeyID ? 'ACTIVE' : 'VERIFY_ONLY',
        createdAt: key.createdAt ?? null,
        revokedAt: key.revokedAt ?? null
      }))
    };
  } finally {
    db.close();
  }
}

export async function getSecurityDashboard() {
  const [securityReport, alerts] = await Promise.all([
    getSecurityReport(),
    getAlertData(),
  ]);
  const report = securityReport ?? {
    filename: null,
    generatedAt: null,
    overallStatus: 'UNKNOWN',
    passed: 0,
    failed: 0,
    total: 0,
    checks: []
  };
  const keys = await getKeyData();
  const checkpoints = await getAuditCheckpointData();
  const usbDevice = await getUsbDeviceStatus();
  const backup = await getBackupStatusAsync();
  const deploymentSource = isPostgresPersistence()
    ? { providerBackupRecovery: backup.providerRecovery?.available === true }
    : {
        removableStorage: ['CONNECTED', 'NOT_CONNECTED'].includes(usbDevice.status),
      };

  return {
    dashboard: 'CONTROLTOWER AI SECURITY OPERATIONS',
    generatedAt: new Date().toISOString(),
    dataMode: 'READ_ONLY',
    report,
    alerts,
    keys,
    checkpoints,
    usbDevice,
    backup,
    sourceAvailability: {
      securityReport: securityReport !== null,
      alertState: alerts.state !== null,
      keyRegistry: keys.available,
      checkpointDirectory: checkpoints.available,
      ...deploymentSource,
    }
  };
}
