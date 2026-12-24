import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runSecurityMonitor } from '../srv/lib/security-monitor-service.js'

test('writes a report and alert history from completed security checks', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'controltower-monitor-test-'))
  const checkedAt = new Date('2026-01-02T03:04:05.000Z')
  const results = [
    { status: 'PASS', detail: 'Concurrency check passed.' },
    { status: 'PASS', detail: 'Replay check passed.' },
  ]

  try {
    const result = await runSecurityMonitor({
      now: () => checkedAt,
      reportDirectory: path.join(root, 'reports', 'security-monitor'),
      checkRunner: () => results.shift(),
    })

    const reportRoot = path.join(root, 'reports', 'security-monitor')
    const report = JSON.parse(readFileSync(path.join(reportRoot, result.reportFilename), 'utf8'))
    const alertDirectory = path.join(reportRoot, 'alerts')
    const state = JSON.parse(readFileSync(path.join(alertDirectory, 'alert-state.json'), 'utf8'))
    const history = readFileSync(path.join(alertDirectory, 'alert-history.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map(line => JSON.parse(line))

    assert.equal(result.overallStatus, 'HEALTHY')
    assert.equal(report.total, 2)
    assert.equal(report.passed, 2)
    assert.equal(state.status, 'HEALTHY')
    assert.deepEqual(history[0].failedChecks, [])
    assert.equal(history[0].monitorReport, result.reportFilename)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('records failing checks as alerts instead of reporting healthy', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'controltower-monitor-test-'))
  const outcomes = [
    { status: 'PASS', detail: 'Concurrency check passed.' },
    { status: 'FAIL', detail: 'Replay check failed.' },
  ]

  try {
    const result = await runSecurityMonitor({
      reportDirectory: path.join(root, 'reports', 'security-monitor'),
      checkRunner: () => outcomes.shift(),
    })
    const alerts = JSON.parse(readFileSync(
      path.join(root, 'reports', 'security-monitor', 'alerts', 'alert-state.json'),
      'utf8'
    ))

    assert.equal(result.overallStatus, 'ALERT')
    assert.equal(result.failed, 1)
    assert.deepEqual(alerts.failedChecks, ['Duplicate receipt replay protection'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('runs the existing isolated checks without leaving fixture databases in the workspace', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'controltower-monitor-test-'))
  const backend = process.cwd()
  const fixtures = [
    'phase20-concurrency-isolated-test.sqlite',
    'phase20-replay-isolated-test.sqlite',
  ]

  try {
    const before = new Map(fixtures.map(filename => [
      filename,
      existsSync(path.join(backend, filename))
        ? createHash('sha256').update(readFileSync(path.join(backend, filename))).digest('hex')
        : null,
    ]))
    const result = await runSecurityMonitor({
      reportDirectory: path.join(root, 'reports', 'security-monitor'),
    })
    assert.equal(result.total, 2)
    assert.equal(result.overallStatus, 'HEALTHY')
    for (const fixture of fixtures) {
      const fixturePath = path.join(backend, fixture)
      if (before.get(fixture) === null) {
        assert.equal(existsSync(fixturePath), false)
      } else {
        assert.equal(
          createHash('sha256').update(readFileSync(fixturePath)).digest('hex'),
          before.get(fixture)
        )
      }
    }
    assert.ok(readdirSync(root).includes('reports'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
