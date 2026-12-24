import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REPORT_DIRECTORY = process.env.CONTROLTOWER_SECURITY_REPORT_DIRECTORY
  ? path.resolve(process.env.CONTROLTOWER_SECURITY_REPORT_DIRECTORY)
  : path.join(BACKEND_ROOT, 'reports', 'security-monitor');
const CHECKS = [
  {
    name: 'Concurrent receipt consumption protection',
    script: 'phase20-concurrency-isolated-test.cjs',
  },
  {
    name: 'Duplicate receipt replay protection',
    script: 'phase20-replay-isolated-test.cjs',
  },
];

function runCheck(script, fixtureDirectory, spawn = spawnSync) {
  const result = spawn(
    process.execPath,
    [path.join(BACKEND_ROOT, script)],
    {
      cwd: BACKEND_ROOT,
      env: {
        ...process.env,
        CONTROLTOWER_TEST_FIXTURE_DIR: fixtureDirectory,
      },
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    }
  );

  if (result.error || result.status !== 0) {
    const detail = result.error
      ? `Check could not complete: ${result.error.message}`
      : `Check exited with code ${result.status ?? 'unknown'}.`;
    return { status: 'FAIL', detail };
  }

  return { status: 'PASS', detail: 'The isolated security regression check passed.' };
}

function atomicWriteJSON(filename, value) {
  const temporary = `${filename}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  renameSync(temporary, filename);
}

function nextReportFilename(generatedAt, reportDirectory) {
  const timestamp = generatedAt.replace(/[^0-9]/g, '');
  let suffix = Number(timestamp);
  let filename = `security-report-${suffix}.json`;
  while (existsSync(path.join(reportDirectory, filename))) {
    suffix += 1;
    filename = `security-report-${suffix}.json`;
  }
  return filename;
}

export async function runSecurityMonitor({
  now = () => new Date(),
  checkRunner = runCheck,
  reportDirectory = REPORT_DIRECTORY,
} = {}) {
  const fixtureDirectory = mkdtempSync(path.join(tmpdir(), 'controltower-security-monitor-'));
  try {
    const checks = CHECKS.map(check => {
      const result = checkRunner(check.script, fixtureDirectory);
      return {
        name: check.name,
        status: result.status,
        detail: result.detail,
      };
    });
    const generatedAt = now().toISOString();
    const passed = checks.filter(check => check.status === 'PASS').length;
    const failed = checks.length - passed;
    const overallStatus = failed === 0 ? 'HEALTHY' : 'ALERT';
    const filename = nextReportFilename(generatedAt, reportDirectory);
    const report = {
      generatedAt,
      overallStatus,
      passed,
      failed,
      total: checks.length,
      checks,
    };

    const alertDirectory = path.join(reportDirectory, 'alerts');
    mkdirSync(alertDirectory, { recursive: true });
    atomicWriteJSON(path.join(reportDirectory, filename), report);

    const failedChecks = checks
      .filter(check => check.status !== 'PASS')
      .map(check => check.name);
    const alertEvent = {
      eventTime: generatedAt,
      eventType: 'SECURITY_SCAN_COMPLETED',
      status: overallStatus,
      failedChecks,
      monitorReport: filename,
    };
    appendFileSync(
      path.join(alertDirectory, 'alert-history.jsonl'),
      `${JSON.stringify(alertEvent)}\n`,
      { encoding: 'utf8', flag: 'a' }
    );
    atomicWriteJSON(path.join(alertDirectory, 'alert-state.json'), {
      updatedAt: generatedAt,
      status: overallStatus,
      failedChecks,
      lastReport: filename,
    });

    return {
      generatedAt,
      overallStatus,
      passed,
      failed,
      total: checks.length,
      reportFilename: filename,
    };
  } finally {
    rmSync(fixtureDirectory, { recursive: true, force: true });
  }
}
