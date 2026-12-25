
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ShieldCheck, LayoutDashboard, KeyRound, FileCheck2,
  Database,Bell, Settings, RefreshCw,
  CheckCircle2, Clock3, Server,
  LockKeyhole, ArrowUpRight, Menu, X, AlertTriangle,
  Wifi, WifiOff, Search, ListChecks, Usb
} from 'lucide-react'
import {
  isSuccessfulActionResponse,
  isSuccessfulSimulatorExecution,
} from './operation-result.js'
import { createReceiptAuditSummary } from './receipt-audit-summary.js'
import { isLocalDevelopmentMode } from './environment.js'
import {
  canCreateHostedBackup,
  getUsbCompanionBackupStatus,
  getUsbCompanionStatus,
  inspectEncryptedBackupWithCompanion,
  sendHostedBackupToCompanion,
} from './usb-companion.js'
import './App.css'

const API_URL = '/odata/v4/control-tower/getSecurityDashboard()'
const IS_LOCAL_DEVELOPMENT = isLocalDevelopmentMode({
  dev: import.meta.env.DEV,
  appMode: import.meta.env.VITE_APP_MODE,
})

function getAuthHeader(credentials) {
  if (!credentials?.username || !credentials?.password) {
    throw new Error('Authentication is required')
  }

  return 'Basic ' + btoa(`${credentials.username}:${credentials.password}`)
}

async function getRequestAuthHeaders(credentials) {
  if (IS_LOCAL_DEVELOPMENT) {
    return { Authorization: getAuthHeader(credentials) }
  }

  if (typeof credentials?.getAccessTokenSilently !== 'function') {
    throw new Error('Auth0 authentication is required')
  }

  const token = await credentials.getAccessTokenSilently()
  if (!token) throw new Error('Auth0 did not provide an API access token')
  return { Authorization: `Bearer ${token}` }
}

function useEntityQueue(endpoint, enabled, credentials, refreshIntervalMs = 30000) {
  const [items, setItems] = useState([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const refresh = useCallback(() => {
    setRefreshVersion(version => version + 1)
  }, [])

  useEffect(() => {
    if (!enabled) return undefined

    let cancelled = false
    let timer
    let initialLoad = true
    const load = async () => {
      if (initialLoad && !cancelled) setLoading(true)
      try {
        const response = await fetch(`/odata/v4/control-tower/${endpoint}`, {
          headers: {
            Accept: 'application/json',
            ...await getRequestAuthHeaders(credentials),
          },
        })
        if (!response.ok) {
          throw new Error(`${endpoint} returned HTTP ${response.status}`)
        }

        const payload = await response.json()
        if (!Array.isArray(payload.value)) {
          throw new Error(`${endpoint} returned an invalid work queue`)
        }

        if (!cancelled) {
          setItems(payload.value)
          setError('')
        }
      } catch (loadError) {
        if (!cancelled) setError(loadError.message)
      } finally {
        if (initialLoad) {
          initialLoad = false
          if (!cancelled) {
            setLoading(false)
            setLoaded(true)
          }
        }
        if (!cancelled) timer = window.setTimeout(load, refreshIntervalMs)
      }
    }

    load()

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [endpoint, enabled, credentials, refreshIntervalMs, refreshVersion])

  return { items, error, loading, loaded, refresh }
}

function useAdminOperationsQueue(credentials) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const refresh = useCallback(() => {
    setRefreshVersion(version => version + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    let timer
    let initialLoad = true
    const load = async () => {
      if (initialLoad && !cancelled) setLoading(true)
      try {
        const response = await fetch('/odata/v4/control-tower/getAdminOperationsOverview', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...await getRequestAuthHeaders(credentials, 'POST'),
          },
          body: JSON.stringify({}),
        })
        const envelope = await response.json()
        if (!response.ok) {
          throw new Error(envelope.error?.message || `Admin operations failed with HTTP ${response.status}`)
        }

        const value = envelope.value ?? envelope
        const overview = typeof value === 'string' ? JSON.parse(value) : value
        if (!overview || !Array.isArray(overview.records) || !Array.isArray(overview.reminders)) {
          throw new Error('Admin operations returned an invalid overview')
        }

        if (!cancelled) {
          setData(overview)
          setError('')
        }
      } catch (loadError) {
        if (!cancelled) setError(loadError.message)
      } finally {
        if (initialLoad) {
          initialLoad = false
          if (!cancelled) setLoading(false)
        }
        if (!cancelled) timer = window.setTimeout(load, 30000)
      }
    }

    load()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [credentials, refreshVersion])

  return { data, error, loading, refresh }
}

function useExecutionIssuerQueue(enabled, credentials) {
  const [items, setItems] = useState([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const refresh = useCallback(() => {
    setRefreshVersion(version => version + 1)
  }, [])

  useEffect(() => {
    if (!enabled) return undefined

    let cancelled = false
    let timer
    let initialLoad = true
    const load = async () => {
      if (initialLoad && !cancelled) setLoading(true)
      try {
        const response = await fetch('/odata/v4/control-tower/getExecutionIssuerQueue', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...await getRequestAuthHeaders(credentials, 'POST'),
          },
          body: JSON.stringify({}),
        })
        const envelope = await response.json()
        if (!response.ok) {
          throw new Error(envelope.error?.message || `Execution queue failed with HTTP ${response.status}`)
        }

        const value = envelope.value ?? envelope
        const queue = typeof value === 'string' ? JSON.parse(value) : value
        if (!Array.isArray(queue)) {
          throw new Error('Execution issuer queue returned an invalid response')
        }

        if (!cancelled) {
          setItems(queue)
          setError('')
        }
      } catch (loadError) {
        if (!cancelled) setError(loadError.message)
      } finally {
        if (initialLoad) {
          initialLoad = false
          if (!cancelled) setLoading(false)
        }
        if (!cancelled) timer = window.setTimeout(load, 10000)
      }
    }

    load()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [enabled, credentials, refreshVersion])

  return { items, error, loading, refresh }
}

function useExecutionIssuerCandidates(enabled, credentials) {
  const [items, setItems] = useState([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const refresh = useCallback(() => {
    setRefreshVersion(version => version + 1)
  }, [])

  useEffect(() => {
    if (!enabled) return undefined

    let cancelled = false
    const load = async () => {
      setLoading(true)
      try {
        const response = await fetch('/odata/v4/control-tower/getExecutionIssuerCandidates', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...await getRequestAuthHeaders(credentials, 'POST'),
          },
          body: JSON.stringify({}),
        })
        const envelope = await response.json()
        if (!response.ok) {
          throw new Error(envelope.error?.message || `Execution issuer list failed with HTTP ${response.status}`)
        }

        const value = envelope.value ?? envelope
        const candidates = typeof value === 'string' ? JSON.parse(value) : value
        if (
          !Array.isArray(candidates) ||
          candidates.some(candidate => typeof candidate !== 'string')
        ) {
          throw new Error('Execution issuer list returned an invalid response')
        }

        if (!cancelled) {
          setItems(candidates)
          setError('')
        }
      } catch (loadError) {
        if (!cancelled) setError(loadError.message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    load()
    return () => { cancelled = true }
  }, [credentials, enabled, refreshVersion])

  return { items, error, loading, refresh }
}

function useReceiptConsumerQueue(enabled, credentials) {
  const [items, setItems] = useState([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const refresh = useCallback(() => {
    setRefreshVersion(version => version + 1)
  }, [])

  useEffect(() => {
    if (!enabled) return undefined

    let cancelled = false
    let timer
    let initialLoad = true
    const load = async () => {
      if (initialLoad && !cancelled) setLoading(true)
      try {
        const response = await fetch('/odata/v4/control-tower/getReceiptConsumerQueue', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...await getRequestAuthHeaders(credentials, 'POST'),
          },
          body: JSON.stringify({}),
        })
        const envelope = await response.json()
        if (!response.ok) {
          throw new Error(envelope.error?.message || `Receipt inbox failed with HTTP ${response.status}`)
        }

        const value = envelope.value ?? envelope
        const queue = typeof value === 'string' ? JSON.parse(value) : value
        if (!Array.isArray(queue)) {
          throw new Error('Receipt inbox returned an invalid response')
        }

        if (!cancelled) {
          setItems(queue)
          setError('')
        }
      } catch (loadError) {
        if (!cancelled) setError(loadError.message)
      } finally {
        if (initialLoad) {
          initialLoad = false
          if (!cancelled) setLoading(false)
        }
        if (!cancelled) timer = window.setTimeout(load, 10000)
      }
    }

    load()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [enabled, credentials, refreshVersion])

  return { items, error, loading, refresh }
}

const ROLE_LABELS = {
  Requester: 'Requester',
  ApprovalManager: 'Approval Manager',
  ExecutionIssuer: 'Execution Issuer',
  ReceiptConsumer: 'Receipt Consumer',
  Administrator: 'Administrator',
}

function getRoleLabel(user, roles = []) {
  const assignedRoles = roles.map(role => ROLE_LABELS[role]).filter(Boolean)
  return assignedRoles.length
    ? assignedRoles.join(', ')
    : user ? 'No operational role assigned' : 'Not signed in'
}

const navigation = [
  { label: 'Master Tracker', icon: ListChecks },
  { label: 'Overview', icon: LayoutDashboard },
  { label: 'Security Checks', icon: ShieldCheck },
  { label: 'Key Management', icon: KeyRound },
  { label: 'Audit Checkpoints', icon: FileCheck2 },
  { label: 'Backup & Recovery', icon: Database },
  { label: 'Alert History', icon: Bell },
  { label: 'Operations', icon: LockKeyhole },
  { label: 'Admin Operations', icon: FileCheck2 },
  { label: 'Agent Setup', icon: Server },
]

const OPERATIONS_ROLES = ['Requester', 'ApprovalManager', 'ExecutionIssuer', 'ReceiptConsumer']

function canAccessPage(page, roles) {
  if (roles.includes('Administrator')) return true
  if (page === 'Overview') return true
  return page === 'Operations' && roles.some(role => OPERATIONS_ROLES.includes(role))
}

function formatDate(value) {
  if (!value) return 'Not available'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Not available'
    : date.toLocaleString()
}

function App({ auth0 }) {
  const [active, setActive] = useState('Overview')
  const [menuOpen, setMenuOpen] = useState(false)
  const [dashboard, setDashboard] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [lastUpdated, setLastUpdated] = useState(null)
  const [localAuthRequired, setLocalAuthRequired] = useState(false)
  const [loginUsername, setLoginUsername] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [loginSubmitting, setLoginSubmitting] = useState(false)
  const [authCredentials, setAuthCredentials] = useState(null)
  const [signedInUser, setSignedInUser] = useState(null)
  const [userRoles, setUserRoles] = useState([])
  const {
    getAccessTokenSilently,
    isAuthenticated: auth0IsAuthenticated,
    isLoading: auth0IsLoading,
    loginWithRedirect,
    logout,
  } = auth0 ?? {}
  const auth0Credentials = useMemo(
    () => getAccessTokenSilently ? { getAccessTokenSilently } : null,
    [getAccessTokenSilently],
  )
  const requestCredentials = IS_LOCAL_DEVELOPMENT
    ? authCredentials
    : auth0Credentials
  const authRequired = IS_LOCAL_DEVELOPMENT
    ? localAuthRequired
    : !auth0IsLoading && !auth0IsAuthenticated
  const isAdministrator = userRoles.includes('Administrator')
  const currentPage = canAccessPage(active, userRoles) ? active : 'Overview'
  const visibleNavigation = navigation.filter(({ label }) =>
    canAccessPage(label, userRoles)
  )

  const loadDashboard = useCallback(async (manual = false, credentials = requestCredentials) => {
    if (manual) setRefreshing(true)

    try {
      const response = await fetch(API_URL, {
        headers: {
          Accept: 'application/json',
          ...await getRequestAuthHeaders(credentials),
        },
      })

      if (!response.ok) {
        if (IS_LOCAL_DEVELOPMENT && response.status === 401) {
          setAuthCredentials(null)
          setSignedInUser(null)
          setUserRoles([])
          setLocalAuthRequired(true)
        } else if (response.status === 401) {
          setError('Your sign-in expired. Please sign in again.')
          logout?.({ logoutParams: { returnTo: window.location.origin } })
        }
        throw new Error(`Backend returned HTTP ${response.status}`)
      }

      const result = await response.json()
      const data = typeof result.value === 'string'
        ? JSON.parse(result.value)
        : result.value ?? result

      if (!data.report || !data.sourceAvailability) {
        throw new Error('Dashboard response is incomplete')
      }

      setDashboard(data)
      setLastUpdated(new Date().toISOString())
      setError('')
      if (IS_LOCAL_DEVELOPMENT) setLocalAuthRequired(false)
      setSignedInUser(data.currentUser?.id ?? credentials?.username ?? 'Authenticated user')
      setUserRoles(data.currentUser?.roles ?? [])
    } catch (err) {
      if (IS_LOCAL_DEVELOPMENT && err.message === 'Authentication is required') {
        setLocalAuthRequired(true)
      }
      setError(err.message || 'Unable to connect to CAP backend')
    } finally {
      setLoading(false)
      setRefreshing(false)
      setLoginSubmitting(false)
    }
  }, [logout, requestCredentials])

  const handleLogin = useCallback(async (event) => {
    event.preventDefault()
    if (!IS_LOCAL_DEVELOPMENT) {
      setLoginSubmitting(true)
      setError('')
      try {
        await loginWithRedirect?.()
      } catch (loginError) {
        setError(loginError.message || 'Unable to start Auth0 sign-in')
        setLoginSubmitting(false)
      }
      return
    }

    if (!loginUsername.trim() || !loginPassword) {
      setError('Enter both username and password')
      return
    }

    const credentials = {
      username: loginUsername.trim(),
      password: loginPassword,
    }
    setAuthCredentials(credentials)
    setLocalAuthRequired(false)
    setLoginSubmitting(true)
    setError('')
    await loadDashboard(false, credentials)
  }, [loadDashboard, loginPassword, loginUsername, loginWithRedirect])

  const handleLogout = useCallback(() => {
    if (!IS_LOCAL_DEVELOPMENT) {
      logout?.({
        logoutParams: { returnTo: window.location.origin },
      })
      return
    }

    setAuthCredentials(null)
    setDashboard(null)
    setSignedInUser(null)
    setUserRoles([])
    setLoginUsername('')
    setLoginPassword('')
    setError('')
    setActive('Overview')
    setLocalAuthRequired(true)
  }, [logout])


  useEffect(() => {
    const canLoadDashboard = IS_LOCAL_DEVELOPMENT
      ? !authRequired
      : auth0IsAuthenticated && !auth0IsLoading
    if (!canLoadDashboard) return undefined

    const initialTimer = window.setTimeout(() => {
      loadDashboard(false, requestCredentials)
    }, 0)

    const interval = window.setInterval(() => {
      loadDashboard(false, requestCredentials)
    }, 30000)

    return () => {
      window.clearTimeout(initialTimer)
      window.clearInterval(interval)
    }
  }, [auth0IsAuthenticated, auth0IsLoading, authRequired, loadDashboard, requestCredentials])


  const report = dashboard?.report
  const keys = dashboard?.keys
  const checkpoints = dashboard?.checkpoints
  const alerts = dashboard?.alerts
  const usbDevice = dashboard?.usbDevice

  const isHealthy = report?.overallStatus === 'HEALTHY'
  const isAlert = report?.overallStatus === 'ALERT'
  const connected = Boolean(dashboard)
  const sourceCount = Object.values(
    dashboard?.sourceAvailability ?? {}
  ).filter(Boolean).length

  const pageTitle = currentPage === 'Overview' ? 'Security Overview' : currentPage

  if (!IS_LOCAL_DEVELOPMENT && auth0IsLoading) {
    return (
      <div className="loading-screen">
        <ShieldCheck size={38} />
        <h2>CONTROLTOWER AI</h2>
        <p>Checking your sign-in...</p>
      </div>
    )
  }

  if (authRequired) {
    return (
      <div className="login-screen">
        <form className="login-card" onSubmit={handleLogin}>
          <div className="login-brand">
            <ShieldCheck size={34} />
            <h1>CONTROLTOWER AI</h1>
            <p>Security Operations</p>
          </div>
          {IS_LOCAL_DEVELOPMENT ? (
            <>
              <label>
                Username
                <input
                  type="text"
                  value={loginUsername}
                  onChange={(event) => setLoginUsername(event.target.value)}
                  autoComplete="username"
                  autoFocus
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  value={loginPassword}
                  onChange={(event) => setLoginPassword(event.target.value)}
                  autoComplete="current-password"
                />
              </label>
            </>
          ) : (
            <p>Sign in with your CONTROLTOWER AI account.</p>
          )}
          {error && <div className="login-error">{error}</div>}
          <button type="submit" disabled={loginSubmitting}>
            {loginSubmitting ? 'Signing in...' : IS_LOCAL_DEVELOPMENT ? 'Sign in' : 'Continue with Auth0'}
          </button>
        </form>
      </div>
    )
  }

  if (loading && !dashboard) {
    return (
      <div className="loading-screen">
        <ShieldCheck size={38} />
        <h2>CONTROLTOWER AI</h2>
        <p>Connecting to security operations backend...</p>
      </div>
    )
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${menuOpen ? 'sidebar-open' : ''}`}>
        <div className="brand">
          <div className="brand-mark"><ShieldCheck size={25} /></div>
          <div>
            <strong>CONTROLTOWER</strong>
            <span>AI SECURITY PLATFORM</span>
          </div>
          <button className="mobile-close" onClick={() => setMenuOpen(false)}>
            <X />
          </button>
        </div>

        <div className="workspace-label">WORKSPACE</div>

        <nav className="navigation">
          {visibleNavigation.map(({ label, icon: Icon }) => (
            <button
              key={label}
              className={`nav-item ${active === label ? 'active' : ''}`}
              onClick={() => {
                setActive(label)
                setMenuOpen(false)
              }}
            >
              <Icon size={18} />
              <span>{label}</span>
              {active === label && <span className="nav-indicator" />}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="environment">
            <span className="environment-dot" />
            <div>
              <strong>{IS_LOCAL_DEVELOPMENT ? 'LOCAL DEVELOPMENT' : 'PRODUCTION BUILD'}</strong>
              <small>
                {IS_LOCAL_DEVELOPMENT
                  ? 'SQLite and SAP simulator; no SAP system connected'
                  : 'Runtime services depend on deployment configuration'}
              </small>
            </div>
          </div>
          {isAdministrator && (
            <button
              className={`nav-item ${active === 'Settings' ? 'active' : ''}`}
              onClick={() => {
                setActive('Settings')
                setMenuOpen(false)
              }}
            >
              <Settings size={18} /><span>Settings</span>
              {active === 'Settings' && <span className="nav-indicator" />}
            </button>
          )}
          <div className="version">CONTROLTOWER AI <span>v1.0</span></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button className="mobile-menu" onClick={() => setMenuOpen(true)}>
              <Menu />
            </button>
            <div className="breadcrumb">
              Security Operations <span>/</span> {pageTitle}
            </div>
          </div>

          <div className="topbar-actions">
            <div className="preview-indicator">
              <span /> {isAdministrator
                ? (IS_LOCAL_DEVELOPMENT ? 'LOCAL DATA' : 'APPLICATION DATA')
                : 'PERSONAL WORKSPACE'}
            </div>
            <button className="icon-button" title="Notifications">
              <Bell size={18} />
            </button>
            <div className="user-avatar">
              {(signedInUser ?? 'CT').slice(0, 2).toUpperCase()}
            </div>
            <div className="user-label">
              <strong>{signedInUser ?? 'Not signed in'}</strong>
              <small>{getRoleLabel(signedInUser, userRoles)}</small>
            </div>
            <button
              className="logout-button"
              type="button"
              onClick={handleLogout}
              title="Sign out"
            >
              Sign out
            </button>
          </div>
        </header>

        <div className="content">
          {isAdministrator && currentPage !== 'Master Tracker' && currentPage !== 'Settings' && (
          <div className={`preview-banner ${error ? 'connection-error' : ''}`}>
            {error ? <WifiOff size={18} /> : <Wifi size={18} />}
            <div>
              <strong>{error ? 'Backend connection warning' : 'CAP API connected'}</strong>
              <span>
                {error
                  ? `${error}. Displaying the last successfully retrieved snapshot.`
                  : `Connected to CAP · ${sourceCount}/5 data sources available`}
              </span>
            </div>
            <span className="preview-tag">
              {error ? 'WARNING' : IS_LOCAL_DEVELOPMENT ? 'LOCAL' : 'CONNECTED'}
            </span>
          </div>
          )}

          {currentPage === 'Overview' && !isAdministrator ? (
  <PersonalOverviewPage
    signedInUser={signedInUser}
    userRoles={userRoles}
    onOpenOperations={() => setActive('Operations')}
  />
) : currentPage === 'Master Tracker' ? (
  <MasterTrackerPage />
) : currentPage === 'Agent Setup' ? (
<DemoAgentSetupPage authCredentials={requestCredentials} />
) : currentPage === 'Admin Operations' ? (
  <AdminOperationsPage authCredentials={requestCredentials} />
) : currentPage === 'Operations' ? (
  <OperationsPage
    signedInUser={signedInUser}
    userRoles={userRoles}
    authCredentials={requestCredentials}
  />
) : currentPage === 'Settings' ? (
  <SettingsPage
    signedInUser={signedInUser}
    userRoles={userRoles}
    onLogout={handleLogout}
  />
) : currentPage === 'Security Checks' ? (
  <SecurityChecksPage
    checks={report?.checks ?? []}
    generatedAt={report?.generatedAt}
    reportAvailable={dashboard?.sourceAvailability?.securityReport ?? false}
    authCredentials={requestCredentials}
    isAdministrator={isAdministrator}
    onRefresh={() => loadDashboard(true)}
    refreshing={refreshing}
  />

) : currentPage === 'Key Management' ? (
  <KeyManagementPage
    keyData={keys}
    onRefresh={() => loadDashboard(true)}
    refreshing={refreshing}
  />
) : currentPage === 'Audit Checkpoints' ? (
  <AuditCheckpointsPage
    checkpointData={checkpoints}
    onRefresh={() => loadDashboard(true)}
    refreshing={refreshing}
  />
) : currentPage === 'Backup & Recovery' ? (
  <BackupRecoveryPage
    backupData={dashboard?.backup}
    usbDevice={usbDevice}
    authCredentials={requestCredentials}
    isAdministrator={isAdministrator}
    onRefresh={() => loadDashboard(true)}
    refreshing={refreshing}
  />
) : currentPage === 'Alert History' ? (
  <AlertHistoryPage
    alertData={alerts}
    onRefresh={() => loadDashboard(true)}
    refreshing={refreshing}
  />
) : (



            <>

          <section className="page-heading">
            <div>
              <div className="eyebrow">CONTROLTOWER AI / OPERATIONS</div>
              <h1>{pageTitle}</h1>
              <p>Monitor governance, transaction integrity and security resilience.</p>
            </div>
            <button
              className="refresh-button"
              onClick={() => loadDashboard(true)}
              disabled={refreshing}
            >
              <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
              {refreshing ? 'Refreshing...' : 'Refresh data'}
            </button>
          </section>

          <section className={`status-panel ${isAlert ? 'status-alert' : ''}`}>
            <div className="status-icon">
              {isHealthy ? <ShieldCheck size={28} /> : <AlertTriangle size={28} />}
            </div>
            <div className="status-copy">
              <span>LIVE SECURITY MONITOR RESULT</span>
              <h2>
                {isHealthy
                  ? 'All monitored checks passed'
                  : isAlert
                    ? 'Security alert detected'
                    : 'Security status unavailable'}
              </h2>
              <p>Last report: {formatDate(report?.generatedAt)}</p>
            </div>
            <div className="status-score">
              <strong>{report?.passed ?? 0}<span>/{report?.total ?? 0}</span></strong>
              <small>CHECKS PASSED</small>
            </div>
            <div className="status-badge">
              {isHealthy ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
              {report?.overallStatus ?? 'UNKNOWN'}
            </div>
          </section>

          <section className="metrics-grid">
            <Metric
              icon={ShieldCheck}
              label="Security checks"
              value={`${report?.passed ?? 0} / ${report?.total ?? 0}`}
              note={`${report?.failed ?? 0} failed`}
            />
            <Metric
              icon={KeyRound}
              label="Active signing key"
              value={keys?.activeKeyID ?? 'Unavailable'}
              note={`${keys?.keys?.length ?? 0} registered keys`}
              valueClassName="metric-key-value"
            />
            <Metric
              icon={FileCheck2}
              label="Latest checkpoint"
              value={checkpoints?.latest?.sequenceNumber ?? 'Unavailable'}
              note={checkpoints?.latest?.chainStatus ?? 'Status unavailable'}
            />
            <Metric
              icon={Database}
              label="Data sources"
              value={`${sourceCount} / 5`}
              note="Connected monitoring sources"
            />
          </section>

          <section className="dashboard-grid">
            <div className="panel checks-panel">
              <div className="panel-heading">
                <div>
                  <h3>Security control checks</h3>
                  <p>Actual security-monitor report</p>
                </div>
                <span className="count-pill">{report?.total ?? 0} CONTROLS</span>
              </div>

              <div className="check-list">
                {(report?.checks ?? []).map(check => {
                  const passed = check.status === 'PASS'
                  return (
                    <div className="check-row" key={check.name}>
                      {passed
                        ? <CheckCircle2 size={17} className="check-icon" />
                        : <AlertTriangle size={17} className="failure-icon" />}
                      <div className="check-description">
                        <strong>{check.name}</strong>
                        <small>{check.detail}</small>
                      </div>
                      <span className={passed ? 'pass-label' : 'fail-label'}>
                        {check.status}
                      </span>
                    </div>
                  )
                })}
                {!report?.checks?.length && <p>No check records available.</p>}
              </div>
            </div>

            <div className="right-column">
              <div className="panel key-panel">
                <div className="panel-heading">
                  <div>
                    <h3>Signing key status</h3>
                    <p>Persistent key registry</p>
                  </div>
                  <KeyRound size={19} />
                </div>

                {(keys?.keys ?? []).map(key => (
                  <div
                    className={`key-card ${key.status === 'ACTIVE' ? 'active-key' : 'revoked-key'}`}
                    key={key.keyID}
                  >
                    <div className="key-top">
                      <span className={key.status === 'ACTIVE' ? 'key-dot' : 'revoked-dot'} />
                      {key.status} KEY
                    </div>
                    <strong>{key.keyID}</strong>
                    <small>
                      {key.status === 'REVOKED'
                        ? `Revoked: ${formatDate(key.revokedAt)}`
                        : `Created: ${formatDate(key.createdAt)}`}
                    </small>
                    {key.status === 'ACTIVE' && (
                      <div className="key-footer">
                        <LockKeyhole size={14} /> Active registry entry
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="panel resilience-panel">
                <div className="panel-heading">
                  <div>
                    <h3>Audit checkpoints</h3>
                    <p>Signed checkpoint metadata</p>
                  </div>
                  <Server size={19} />
                </div>

                {checkpoints?.latest ? (
                  <>
                    <Resilience
                      label={`Checkpoint sequence ${checkpoints.latest.sequenceNumber}`}
                      detail={`Chain status: ${checkpoints.latest.chainStatus}`}
                    />
                    <Resilience
                      label="Signature algorithm"
                      detail={checkpoints.latest.algorithm ?? 'Not available'}
                    />
                    <Resilience
                      label="Audit events"
                      detail={`${checkpoints.latest.eventCount ?? 0} recorded events`}
                    />
                    <Resilience
                      label="Created"
                      detail={formatDate(checkpoints.latest.createdAt)}
                    />
                  </>
                ) : (
                  <p>Checkpoint data unavailable.</p>
                )}
              </div>
            </div>
          </section>

          <section className="panel activity-panel">
            <div className="panel-heading">
              <div>
                <h3>Security activity</h3>
                <p>Actual alert and recovery history</p>
              </div>
              <button
                className="text-button"
                onClick={() => setActive('Alert History')}
              >
                View history <ArrowUpRight size={15} />
              </button>
            </div>

            <div className="timeline">
              {(alerts?.history ?? []).slice().reverse().map((event, index) => {
                const success = event.status === 'HEALTHY'
                return (
                  <div className="timeline-row" key={`${event.eventTime}-${index}`}>
                    <div className={`timeline-marker ${success ? 'success' : 'info'}`}>
                      {success
                        ? <CheckCircle2 size={15} />
                        : <AlertTriangle size={15} />}
                    </div>
                    <div className="timeline-copy">
                      <strong>{event.eventType.replaceAll('_', ' ')}</strong>
                      <span>
                        {event.status} · {(event.failedChecks ?? []).join(', ') || 'No failed checks'}
                      </span>
                    </div>
                    <time><Clock3 size={13} /> {formatDate(event.eventTime)}</time>
                  </div>
                )
              })}
              {!alerts?.history?.length && <p>No alert history available.</p>}
            </div>
          </section>

          <footer className="footer">
            <span><span className="footer-dot" /> {connected ? 'CAP CONNECTED' : 'DISCONNECTED'}</span>
            <span>
              Last frontend refresh: {formatDate(lastUpdated)}
            </span>
            <span>CONTROLTOWER AI · 2026</span>
          </footer>
                      </>
          )}
        </div>
      </main>
    </div>
  )
}

function formatAuditDetails(value) {
  if (typeof value !== 'string') return JSON.stringify(value ?? {}, null, 2)
  try {
    return JSON.stringify(JSON.parse(value), null, 2)
  } catch {
    return value
  }
}

function AdminOperationsPage({ authCredentials }) {
  const { data, error, loading, refresh } = useAdminOperationsQueue(authCredentials)
  const [receiptAuditSummary, setReceiptAuditSummary] = useState(null)
  const [expandedRecordID, setExpandedRecordID] = useState(null)
  const records = data?.records ?? []
  const reminders = data?.reminders ?? []

  return (
    <div className="admin-operations-page">
      <section className="page-heading">
        <div>
          <div className="eyebrow">CONTROLTOWER AI / ADMINISTRATION</div>
          <h1>Admin Operations</h1>
          <p>Read-only request, approval, execution and receipt activity across operational roles.</p>
        </div>
        <button className="refresh-button" type="button" onClick={refresh} disabled={loading}>
          <RefreshCw size={16} className={loading ? 'spin' : ''} />
          {loading ? 'Refreshing...' : 'Refresh operations'}
        </button>
      </section>

      <section className="admin-ops-notice">
        <strong>30-day Administrator activity view</strong>
        <span>
          Reminder inbox entries expire 30 days after receipt. Original requests, policy decisions,
          approvals and audit records are retained.
        </span>
        <span>
          First reminders are sent after 24 hours and repeat daily until resolved.
          {data?.generatedAt ? ` Results refreshed ${formatDate(data.generatedAt)}.` : ''}
        </span>
        {data?.emailDelivery && (
          <span className={data.emailDelivery.configured ? 'admin-ops-email-ready' : 'admin-ops-email-warning'}>
            {data.emailDelivery.message}
          </span>
        )}
        {data?.executionAudit?.verificationError && (
          <span className="admin-ops-email-warning">
            Execution audit evidence: {data.executionAudit.verificationError}
          </span>
        )}
      </section>

      {error && <p className="admin-ops-error" role="alert">{error}</p>}

      <section className="admin-ops-panel">
        <div className="admin-ops-panel-heading">
          <div>
            <h2>Administrator reminders</h2>
            <p>Overdue approval, issuer and receipt-consumption actions</p>
          </div>
          <strong>{reminders.length}</strong>
        </div>
        {reminders.length ? (
          <div className="admin-ops-reminders">
            {reminders.map(reminder => (
              <article className="admin-ops-reminder" key={reminder.ID}>
                <div>
                  <strong>{reminder.title}</strong>
                  <span>{reminder.message}</span>
                  <small>
                    Request {reminder.requestID} · {reminder.workflow} · received {formatDate(reminder.receivedAt)}
                  </small>
                </div>
                <div className="admin-ops-reminder-status">
                  <strong>{reminder.emailStatus}</strong>
                  {reminder.emailError && <span>{reminder.emailError}</span>}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <p className="admin-ops-empty">
            {loading ? 'Loading reminders...' : 'No active overdue reminders.'}
          </p>
        )}
      </section>

      <section className="admin-ops-panel">
        <div className="admin-ops-panel-heading">
          <div>
            <h2>Workflow results · last 30 days</h2>
            <p>Expand a request to inspect its policy snapshot and role-by-role decisions.</p>
          </div>
          <strong>{records.length}</strong>
        </div>
        {records.length ? (
          <div className="admin-ops-records">
            {records.map(record => {
              const request = record.request
              const isExpanded = expandedRecordID === request.ID
              return (
                <details
                  className="admin-ops-record"
                  key={request.ID}
                  open={isExpanded}
                >
                  <summary
                    aria-expanded={isExpanded}
                    onClick={(event) => {
                      event.preventDefault()
                      setExpandedRecordID(currentID =>
                        currentID === request.ID ? null : request.ID
                      )
                    }}
                  >
                    <strong>{request.ID}</strong>
                    <span>{request.actionType} · {request.amount} {request.currency}</span>
                    <span>Policy: {request.evaluationDecision || 'NOT EVALUATED'}</span>
                    <span>Control: {request.controlDecision || 'PENDING'}</span>
                    <time>{formatDate(record.latestActivityAt)}</time>
                  </summary>
                  <div className="admin-ops-record-body">
                    <section>
                      <h3>Request</h3>
                      <dl>
                        <div><dt>Requester</dt><dd>{request.requestedBy || 'Not available'}</dd></div>
                        <div><dt>Status</dt><dd>{request.status || 'Not available'}</dd></div>
                        <div><dt>Submitted</dt><dd>{formatDate(request.createdAt)}</dd></div>
                        <div><dt>Policy result</dt><dd>{request.evaluationDecision || 'Not evaluated'} · {request.evaluationReason || ''}</dd></div>
                        <div><dt>Control result</dt><dd>{request.controlDecision || 'Not evaluated'} · {request.controlReason || ''}</dd></div>
                        <div><dt>Payload</dt><dd><pre>{formatAuditDetails(request.payload)}</pre></dd></div>
                      </dl>
                    </section>

                    <section>
                      <h3>Policy evaluations</h3>
                      {record.policyEvaluations.length ? record.policyEvaluations.map((evaluation, index) => (
                        <details className="admin-ops-subrecord" key={`${evaluation.ID}-${index}`}>
                          <summary>
                            {evaluation.policyVersion} · {evaluation.decision} · {formatDate(evaluation.evaluatedAt)}
                          </summary>
                          <p><strong>Policy ID:</strong> {evaluation.policyID || 'No applicable policy'}</p>
                          <p><strong>Decision reason:</strong> {evaluation.reason || 'Not available'}</p>
                          <h4>Policy terms captured at evaluation</h4>
                          <pre>{evaluation.policySnapshot
                            ? formatAuditDetails(evaluation.policySnapshot)
                            : 'No policy snapshot was captured for this historical evaluation.'}</pre>
                          {evaluation.currentPolicy && (
                            <details className="admin-ops-current-policy">
                              <summary>Current policy values (may differ from the evaluated version)</summary>
                              <pre>{formatAuditDetails(evaluation.currentPolicy)}</pre>
                            </details>
                          )}
                        </details>
                      )) : <p>No policy evaluation record.</p>}
                    </section>

                    <section>
                      <h3>Risk assessments</h3>
                      {record.riskAssessments.length ? record.riskAssessments.map((risk, index) => (
                        <details className="admin-ops-subrecord" key={`${risk.assessedAt}-${index}`}>
                          <summary>{risk.riskLevel} · score {risk.riskScore} · {formatDate(risk.assessedAt)}</summary>
                          <pre>{formatAuditDetails(risk.riskFactors)}</pre>
                        </details>
                      )) : <p>No risk assessment record.</p>}
                    </section>

                    <section>
                      <h3>Approval Manager decisions</h3>
                      {record.approvals.length ? record.approvals.map(approval => (
                        <article className="admin-ops-result" key={approval.ID}>
                          <strong>{approval.status} · {approval.decision || 'PENDING'}</strong>
                          <span>Assigned to {approval.assignedApprover || 'Not assigned'}</span>
                          <span>
                            Decided by {approval.decidedBy || 'Not recorded'} · {formatDate(approval.decidedAt)}
                          </span>
                          <p>{approval.comments || 'No approval comments.'}</p>
                        </article>
                      )) : <p>No approval was required or recorded.</p>}
                    </section>

                    <section>
                      <h3>Execution Issuer activity</h3>
                      <p>
                        Assigned to {request.assignedExecutionIssuer || 'No issuer assigned'} ·
                        {' '}{formatDate(request.executionIssuerAssignedAt)}
                      </p>
                      {record.authorizations.map(authorization => (
                        <article className="admin-ops-result" key={authorization.ID}>
                          <strong>{authorization.status} · {authorization.authorizationType}</strong>
                          <span>Issuer {authorization.issuer || 'Not recorded'} · {formatDate(authorization.authorizedAt)}</span>
                          <p>{authorization.authorizationReason || 'No authorization reason recorded.'}</p>
                        </article>
                      ))}
                      {record.executionEvents.map((event, index) => (
                        <article className="admin-ops-result" key={`${event.checkpointID}-${index}`}>
                          <strong>{event.eventType} · {event.status} · audit {event.chainStatus}</strong>
                          <span>{formatDate(event.occurredAt)} · checkpoint {event.checkpointID || 'Not available'}</span>
                          <span>SHA-256 {event.transactionHash || 'Not available'}</span>
                        </article>
                      ))}
                      {!record.authorizations.length && !record.executionEvents.length && (
                        <p>No execution authorization or simulator result recorded.</p>
                      )}
                    </section>

                    <section>
                      <h3>Receipt Consumer results</h3>
                      {record.receiptInbox.map((entry, index) => (
                        <article className="admin-ops-result" key={`${entry.executionID}-${index}`}>
                          <strong>{entry.status} · received {formatDate(entry.receivedAt)}</strong>
                          <span>Issuer {entry.sourceIssuer || 'Not recorded'} · expires {formatDate(entry.expiresAt)}</span>
                          {entry.consumedBy && (
                            <span>Consumed by {entry.consumedBy} · {formatDate(entry.consumedAt)}</span>
                          )}
                          {entry.failureReason && <p>{entry.failureReason}</p>}
                        </article>
                      ))}
                      {record.receiptConsumptions.map(consumption => (
                        <article className="admin-ops-result" key={consumption.ID}>
                          <strong>{consumption.consumptionStatus}</strong>
                          <span>Consumed by {consumption.consumedBy || 'Not recorded'} · {formatDate(consumption.consumedAt)}</span>
                          <span>Transaction SHA-256 {consumption.transactionHash || 'Not available'}</span>
                          {consumption.consumptionStatus === 'CONSUMED' && (
                            <button
                              className="receipt-audit-open"
                              type="button"
                              onClick={() => setReceiptAuditSummary(createReceiptAuditSummary({
                                ID: consumption.ID,
                                request_ID: request.ID,
                                consumptionStatus: consumption.consumptionStatus,
                                transactionHash: consumption.transactionHash,
                                createdBy: consumption.consumedBy,
                                consumedAt: consumption.consumedAt,
                                receiptExpiresAt: consumption.receiptExpiresAt,
                              }))}
                            >
                              View audit summary
                            </button>
                          )}
                        </article>
                      ))}
                      {!record.receiptInbox.length && !record.receiptConsumptions.length && (
                        <p>No receipt handoff or consumption record.</p>
                      )}
                    </section>
                  </div>
                </details>
              )
            })}
          </div>
        ) : (
          <p className="admin-ops-empty">
            {loading ? 'Loading workflow results...' : 'No workflow results in the last 30 days.'}
          </p>
        )}
      </section>

      {receiptAuditSummary && createPortal(
        <div className="receipt-print-overlay">
          <section
            className="receipt-print-report"
            role="dialog"
            aria-modal="true"
            aria-labelledby="receipt-print-title"
          >
            <div className="receipt-print-actions">
              <button type="button" onClick={() => window.print()}>
                Print / Save as PDF
              </button>
              <button type="button" onClick={() => setReceiptAuditSummary(null)}>
                Close summary
              </button>
            </div>
            <header className="receipt-print-header">
              <p>CONTROLTOWER AI · ADMIN AUDIT</p>
              <h2 id="receipt-print-title">Receipt Audit Summary</h2>
            </header>
            <p className="receipt-print-disclaimer">
              Human-readable audit evidence only. This document is not an authorization token.
              The signed receipt was verified by the server before consumption.
            </p>
            <dl>
              <div><dt>Consumption record</dt><dd>{receiptAuditSummary.consumptionID || 'Not available'}</dd></div>
              <div><dt>Request ID</dt><dd>{receiptAuditSummary.requestID || 'Not available'}</dd></div>
              <div><dt>Consumption status</dt><dd>{receiptAuditSummary.status || 'Not available'}</dd></div>
              <div><dt>Consumed by</dt><dd>{receiptAuditSummary.consumedBy || 'Not available'}</dd></div>
              <div><dt>Consumed at</dt><dd>{formatDate(receiptAuditSummary.consumedAt)}</dd></div>
              <div><dt>Receipt expires at</dt><dd>{formatDate(receiptAuditSummary.receiptExpiresAt)}</dd></div>
              <div>
                <dt>Transaction SHA-256</dt>
                <dd className="receipt-print-hash">{receiptAuditSummary.transactionHash || 'Not available'}</dd>
              </div>
              <div><dt>Summary generated at</dt><dd>{formatDate(receiptAuditSummary.generatedAt)}</dd></div>
            </dl>
          </section>
        </div>,
        document.body,
      )}
    </div>
  )
}

function OperationsPage({ signedInUser, userRoles = [], authCredentials }) {
  const isAdministrator = userRoles.includes('Administrator')
  const isRequester = userRoles.includes('Requester')
  const canManageApprovals = userRoles.includes('ApprovalManager')
  const canExecute = userRoles.includes('ExecutionIssuer')
  const isExecutionIssuer = userRoles.includes('ExecutionIssuer')
  const canConsumeReceipts = userRoles.includes('ReceiptConsumer')
  const approvalQueue = useEntityQueue(
    'ApprovalRequests?$top=50&$orderby=requestedAt desc',
    canManageApprovals,
    authCredentials,
    10000
  )
  const executionQueue = useEntityQueue(
    'ExecutionAuthorizations?$top=50&$orderby=authorizedAt desc',
    canExecute,
    authCredentials
  )
  const executionIssuerQueue = useExecutionIssuerQueue(
    isExecutionIssuer,
    authCredentials
  )
  const receiptQueue = useEntityQueue(
    'ReceiptConsumptions?$top=50&$orderby=consumedAt desc',
    canConsumeReceipts,
    authCredentials
  )
  const receiptInboxQueue = useReceiptConsumerQueue(canConsumeReceipts, authCredentials)
  const requestAssignmentQueue = useEntityQueue(
    'Requests?$filter=assignedExecutionIssuer eq null&$select=ID,requestedBy,actionType,amount,currency,controlDecision,assignedExecutionIssuer,createdAt&$top=50&$orderby=createdAt desc',
    isAdministrator,
    authCredentials
  )
  const executionIssuerCandidates = useExecutionIssuerCandidates(
    isAdministrator,
    authCredentials
  )
  const agentCatalog = useEntityQueue(
    isAdministrator
      ? 'Agents?$select=ID,agentName,status&$orderby=agentName'
      : 'Agents?$select=ID,agentName&$orderby=agentName',
    isAdministrator || isRequester,
    authCredentials
  )
  const knownApprovalIDs = useRef(new Set())
  const hasLoadedApprovalQueue = useRef(false)
  const [newApprovalNotice, setNewApprovalNotice] = useState('')
  const [approvalID, setApprovalID] = useState('')
  const [approvalReview, setApprovalReview] = useState(null)
  const [approvalReviewError, setApprovalReviewError] = useState('')
  const [requestID, setRequestID] = useState('')
  const [receipt, setReceipt] = useState('')
  const [comments, setComments] = useState('')
  const [agentID, setAgentID] = useState('')
  const [killSwitchAgentID, setKillSwitchAgentID] = useState('')
  const [killSwitchReason, setKillSwitchReason] = useState('')
  const [actionType, setActionType] = useState('')
  const [amount, setAmount] = useState('')
  const [currency, setCurrency] = useState('')
  const [purpose, setPurpose] = useState('')
  const [issuerAssignmentID, setIssuerAssignmentID] = useState('')
  const [proposalAgentID, setProposalAgentID] = useState('')
  const [proposalDescription, setProposalDescription] = useState('')
  const [proposalDataTransferConfirmed, setProposalDataTransferConfirmed] = useState(false)
  const [aiProposalJSON, setAIProposalJSON] = useState('')
  const [aiProviderStatus, setAIProviderStatus] = useState({
    loading: true,
    configured: false,
    reason: '',
    error: '',
  })
  const [result, setResult] = useState(null)
  const [running, setRunning] = useState(false)
  const selectedIssuerRequest = isExecutionIssuer
    ? executionIssuerQueue.items.find(item => item.requestID === requestID)
    : null
  const executionApprovalID = selectedIssuerRequest && !selectedIssuerRequest.approvalID
    ? ''
    : approvalID
  const pendingReceiptCount = receiptInboxQueue.items.filter(item => item.canConsume).length

  useEffect(() => {
    if (!canManageApprovals || !approvalQueue.loaded) return

    if (!hasLoadedApprovalQueue.current) {
      approvalQueue.items.forEach(approval => knownApprovalIDs.current.add(approval.ID))
      hasLoadedApprovalQueue.current = true
      return
    }

    const newPending = approvalQueue.items.filter(approval =>
      approval.status === 'PENDING' &&
      !knownApprovalIDs.current.has(approval.ID)
    )
    approvalQueue.items.forEach(approval => knownApprovalIDs.current.add(approval.ID))
    if (newPending.length) {
      setNewApprovalNotice(
        newPending.length === 1
          ? 'A new approval request has arrived. Review the pending request below.'
          : `${newPending.length} new approval requests have arrived. Review them below.`
      )
    }
  }, [approvalQueue.items, approvalQueue.loaded, canManageApprovals])
  useEffect(() => {
    if (!isRequester) return undefined

    let cancelled = false
    const loadProviderStatus = async () => {
      try {
        const response = await fetch('/odata/v4/control-tower/getAIProposalProviderStatus', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...await getRequestAuthHeaders(authCredentials, 'POST'),
          },
          body: JSON.stringify({}),
        })
        const payload = await response.json()
        if (!response.ok) {
          throw new Error(payload.error?.message || `AI Core status check failed with HTTP ${response.status}`)
        }

        const status = payload.value ?? payload
        if (typeof status.configured !== 'boolean' || typeof status.reason !== 'string') {
          throw new Error('AI Core status response is incomplete')
        }
        if (!cancelled) {
          setAIProviderStatus({
            loading: false,
            configured: status.configured,
            reason: status.reason,
            error: '',
          })
        }
      } catch (error) {
        if (!cancelled) {
          setAIProviderStatus({
            loading: false,
            configured: false,
            reason: '',
            error: error.message,
          })
        }
      }
    }

    loadProviderStatus()
    return () => { cancelled = true }
  }, [isRequester, authCredentials])

  const activeAgents = agentCatalog.items.filter(
    agent => isRequester || String(agent.status).toUpperCase() === 'ACTIVE'
  )
  const unassignedRequests = requestAssignmentQueue.items.filter(request =>
    !request.assignedExecutionIssuer &&
    ['ALLOW', 'APPROVAL_REQUIRED'].includes(request.controlDecision)
  )
  const selectedKillSwitchAgent = agentCatalog.items.find(
    agent => agent.ID === killSwitchAgentID
  )
  const pendingApprovalCount = approvalQueue.items.filter(
    approval => approval.status === 'PENDING'
  ).length
  const orderedApprovalItems = [...approvalQueue.items].sort((a, b) => {
    const pendingOrder = Number(a.status !== 'PENDING') - Number(b.status !== 'PENDING')
    return pendingOrder || String(b.requestedAt || '').localeCompare(String(a.requestedAt || ''))
  })
  const requestIsComplete = agentID.trim()
    && activeAgents.some(agent => agent.ID === agentID)
    && actionType.trim()
    && Number.isFinite(Number(amount))
    && Number(amount) > 0
    && /^[A-Z]{3}$/.test(currency.trim())
    && purpose.trim()

  const callAction = async (action, body) => {
    setRunning(true)
    setResult(null)
    if (action === 'authorizeExecution' || action === 'authorizeRequestExecution') {
      setReceipt('')
    }
    if (action === 'approveApproval' || action === 'rejectApproval') {
      setApprovalReview(null)
    }
    try {
      const response = await fetch(`/odata/v4/control-tower/${action}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...await getRequestAuthHeaders(authCredentials, 'POST'),
        },
        body: JSON.stringify(body),
      })
      const payload = await response.json()
      const actionSucceeded = isSuccessfulActionResponse(response.ok, payload)
      if (response.ok && payload.receipt) setReceipt(payload.receipt)
      if (isSuccessfulSimulatorExecution(action, response.ok, payload)) {
        setApprovalID('')
        setRequestID('')
        setReceipt('')
      }
      if (response.ok && action === 'executeAtSAP' && payload.accepted === true) {
        receiptInboxQueue.refresh()
      }
      if (
        response.ok &&
        action === 'consumeAuthorizationReceipt' &&
        payload.consumed === true
      ) {
        setReceipt('')
        receiptInboxQueue.refresh()
        receiptQueue.refresh()
      }
      if (
        response.ok &&
        (action === 'approveApproval' || action === 'rejectApproval')
      ) {
        approvalQueue.refresh()
      }
      if (response.ok && action === 'assignExecutionIssuer') {
        requestAssignmentQueue.refresh()
      }
      if (
        response.ok &&
        (action === 'authorizeExecution' || action === 'authorizeRequestExecution') &&
        payload.allowed === true
      ) {
        executionIssuerQueue.refresh()
        executionQueue.refresh()
      }
      setResult({
        status: response.status,
        ok: actionSucceeded,
        body: payload,
      })
      return payload
    } catch (error) {
      setResult({
        status: 0,
        ok: false,
        body: { error: { message: error.message } },
      })
      return null
    } finally {
      setRunning(false)
    }
  }

  const loadApprovalReview = async (targetApprovalID = approvalID) => {
    setRunning(true)
    setApprovalReview(null)
    setApprovalReviewError('')
    try {
      const response = await fetch('/odata/v4/control-tower/getApprovalReview', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...await getRequestAuthHeaders(authCredentials, 'POST'),
        },
        body: JSON.stringify({ approvalID: targetApprovalID }),
      })
      const payload = await response.json()
      if (!response.ok) {
        throw new Error(payload.error?.message || `Approval review failed with HTTP ${response.status}`)
      }

      const review = payload.value ?? payload
      if (review.approvalID !== targetApprovalID || !review.requestID || !review.purpose) {
        throw new Error('Approval review response is incomplete')
      }
      setApprovalID(targetApprovalID)
      setApprovalReview(review)
    } catch (error) {
      setApprovalReviewError(error.message)
    } finally {
      setRunning(false)
    }
  }

  const role = getRoleLabel(signedInUser, userRoles)

  const submitRequest = async () => {
    setRunning(true)
    setResult(null)
    let createdRequestID = ''
    try {
      const requestHeaders = await getRequestAuthHeaders(authCredentials, 'POST')
      const createResponse = await fetch('/odata/v4/control-tower/Requests', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...requestHeaders,
        },
        body: JSON.stringify({
          agent_ID: agentID,
          actionType: actionType.trim().toUpperCase(),
          payload: JSON.stringify({ purpose }),
          amount,
          currency,
        }),
      })
      const created = await createResponse.json()
      if (!createResponse.ok || !created.ID) {
        throw new Error(created.error?.message || `Request creation failed with HTTP ${createResponse.status}`)
      }
      createdRequestID = created.ID
      setAgentID('')
      setActionType('')
      setAmount('')
      setCurrency('')
      setPurpose('')

      const executeAction = async (action, body) => {
        const response = await fetch(`/odata/v4/control-tower/${action}`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...requestHeaders,
          },
          body: JSON.stringify(body),
        })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error?.message || `${action} failed with HTTP ${response.status}`)
        return payload
      }

      const [policy, risk] = await Promise.all([
        executeAction('evaluateRequest', { requestID: created.ID }),
        executeAction('evaluateRisk', { requestID: created.ID }),
      ])
      const control = await executeAction('evaluateControl', { requestID: created.ID })
      setRequestID(created.ID)
      setApprovalID(control.approvalID || '')
      setResult({
        status: 200,
        ok: true,
        body: { requestID: created.ID, policy, risk, control },
      })
    } catch (error) {
      setResult({
        status: 0,
        ok: false,
        body: {
          error: { message: error.message },
          ...(createdRequestID
            ? { requestID: createdRequestID, persisted: true }
            : {}),
        },
      })
    } finally {
      setRunning(false)
    }
  }

  const generateProposalDraft = async () => {
    setRunning(true)
    setResult(null)
    setAIProposalJSON('')
    try {
      const response = await fetch('/odata/v4/control-tower/generateAIProposal', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...await getRequestAuthHeaders(authCredentials, 'POST'),
        },
        body: JSON.stringify({
          description: proposalDescription,
          agentID: proposalAgentID,
          dataTransferConfirmed: proposalDataTransferConfirmed,
        }),
      })
      const payload = await response.json()
      if (!response.ok) {
        throw new Error(payload.error?.message || `AI proposal generation failed with HTTP ${response.status}`)
      }

      const draftResult = payload.value ?? payload
      if (draftResult.generated && typeof draftResult.proposal === 'string') {
        setAIProposalJSON(draftResult.proposal)
      }
      setResult({
        status: response.status,
        ok: draftResult.generated === true,
        body: draftResult,
      })
    } catch (error) {
      setResult({
        status: 0,
        ok: false,
        body: { error: { message: error.message } },
      })
    } finally {
      setRunning(false)
    }
  }

  const submitProposalAndEvaluate = async () => {
    setRunning(true)
    setResult(null)
    let acceptedProposal
    try {
      const requestHeaders = await getRequestAuthHeaders(authCredentials, 'POST')
      const postAction = async (action, body) => {
        const response = await fetch(`/odata/v4/control-tower/${action}`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...requestHeaders,
          },
          body: JSON.stringify(body),
        })
        const payload = await response.json()
        if (!response.ok) {
          throw new Error(payload.error?.message || `${action} failed with HTTP ${response.status}`)
        }
        return payload.value ?? payload
      }

      acceptedProposal = await postAction('submitAIProposal', {
        proposal: aiProposalJSON,
      })
      if (!acceptedProposal.accepted) {
        setResult({ status: 200, ok: false, body: acceptedProposal })
        return
      }

      const [policy, risk] = await Promise.all([
        postAction('evaluateRequest', { requestID: acceptedProposal.requestID }),
        postAction('evaluateRisk', { requestID: acceptedProposal.requestID }),
      ])
      const control = await postAction('evaluateControl', { requestID: acceptedProposal.requestID })
      setResult({
        status: 200,
        ok: true,
        body: {
          requestID: acceptedProposal.requestID,
          acceptedProposal,
          policy,
          risk,
          control,
          note: 'Evaluation is not approval or execution. Continue through the separate approval and issuer workflows.',
        },
      })
    } catch (error) {
      setResult({
        status: 0,
        ok: false,
        body: {
          error: { message: error.message },
          ...(acceptedProposal?.accepted
            ? { requestID: acceptedProposal.requestID, persisted: true }
            : {}),
        },
      })
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="operations-page">
      <section className="page-heading">
        <div>
          <p className="eyebrow">ROLE-AWARE WORKFLOWS</p>
          <h1>Operations</h1>
          <span>{role} · Protected CAP actions</span>
          <small className="operations-environment-note">
            Execution adapter: local simulator; no SAP system is connected.
          </small>
        </div>
      </section>

      <div className="operations-grid">
        {isRequester && (
          <section className="operation-card">
            <h2>Submit action request</h2>
            <label>
              Active agent
              <select
                required
                value={agentID}
                onChange={(event) => setAgentID(event.target.value)}
                disabled={agentCatalog.loading || Boolean(agentCatalog.error) || !activeAgents.length}
              >
                <option value="">
                  {agentCatalog.loading
                    ? 'Loading active agents...'
                    : agentCatalog.error
                      ? 'Agent list unavailable'
                      : activeAgents.length
                        ? 'Select an active agent'
                        : 'No active agents available'}
                </option>
                {activeAgents.map(agent => (
                  <option key={agent.ID} value={agent.ID}>
                    {agent.agentName || 'Unnamed agent'} · {agent.ID}
                  </option>
                ))}
              </select>
            </label>
            {agentCatalog.error && <span className="operation-error" role="alert">{agentCatalog.error}</span>}
            <label>
              Action type
              <input
                type="text"
                required
                maxLength={60}
                value={actionType}
                onChange={(event) => setActionType(event.target.value)}
                placeholder="Type an action type (e.g. PURCHASE)"
              />
            </label>
            <label>
              Amount
              <input type="number" min="0.01" step="0.01" required value={amount} onChange={(event) => setAmount(event.target.value)} />
            </label>
            <label>
              Currency
              <input required maxLength={3} pattern="[A-Z]{3}" value={currency} onChange={(event) => setCurrency(event.target.value)} />
            </label>
            <label>
              Business purpose
              <input required value={purpose} onChange={(event) => setPurpose(event.target.value)} />
            </label>
            <button
              type="button"
              disabled={running || !requestIsComplete}
              onClick={submitRequest}
            >
              {running ? 'Creating and evaluating...' : 'Create and evaluate'}
            </button>
          </section>
        )}

        {isAdministrator && (
          <section className="operation-card">
            <h2>Assign execution issuer · {unassignedRequests.length} awaiting assignment</h2>
            <button
              type="button"
              disabled={
                running ||
                requestAssignmentQueue.loading ||
                executionIssuerCandidates.loading
              }
              onClick={() => {
                requestAssignmentQueue.refresh()
                executionIssuerCandidates.refresh()
              }}
            >
              Refresh requests and issuers
            </button>
            <label>
              Execution Issuer user ID
              <select
                required
                value={issuerAssignmentID}
                onChange={(event) => setIssuerAssignmentID(event.target.value)}
                disabled={
                  executionIssuerCandidates.loading ||
                  Boolean(executionIssuerCandidates.error) ||
                  !executionIssuerCandidates.items.length
                }
              >
                <option value="">
                  {executionIssuerCandidates.loading
                    ? 'Loading Execution Issuer users...'
                    : executionIssuerCandidates.error
                      ? 'Execution Issuer list unavailable'
                      : executionIssuerCandidates.items.length
                        ? 'Select an Execution Issuer'
                        : 'No Execution Issuer users available'}
                </option>
                {executionIssuerCandidates.items.map(userID => (
                  <option key={userID} value={userID}>{userID}</option>
                ))}
              </select>
            </label>
            {requestAssignmentQueue.error && (
              <span className="operation-error" role="alert">{requestAssignmentQueue.error}</span>
            )}
            {executionIssuerCandidates.error && (
              <span className="operation-error" role="alert">{executionIssuerCandidates.error}</span>
            )}
            <div className="operation-queue" aria-label="Requests awaiting issuer assignment">
              {unassignedRequests.map(request => (
                <div className="operation-queue-item" key={request.ID}>
                  <strong>{request.controlDecision} · {request.actionType} · {request.currency} {request.amount}</strong>
                  <span>Request {request.ID} · requester {request.requestedBy}</span>
                  <button
                    type="button"
                    disabled={
                      running ||
                      !executionIssuerCandidates.items.includes(issuerAssignmentID)
                    }
                    onClick={() => callAction('assignExecutionIssuer', {
                      requestID: request.ID,
                      issuerID: issuerAssignmentID,
                    })}
                  >
                    Assign issuer
                  </button>
                </div>
              ))}
              {!unassignedRequests.length && !requestAssignmentQueue.error && (
                <span>No evaluated requests are awaiting issuer assignment.</span>
              )}
            </div>
          </section>
        )}

        {isRequester && (
          <section className="operation-card">
            <h2>Generate structured AI proposal</h2>
            <label>
              Active agent
              <select
                required
                value={proposalAgentID}
                onChange={(event) => {
                  setProposalAgentID(event.target.value)
                  setAIProposalJSON('')
                }}
                disabled={agentCatalog.loading || Boolean(agentCatalog.error) || !activeAgents.length}
              >
                <option value="">
                  {agentCatalog.loading
                    ? 'Loading active agents...'
                    : agentCatalog.error
                      ? 'Agent list unavailable'
                      : activeAgents.length
                        ? 'Select an active agent'
                        : 'No active agents available'}
                </option>
                {activeAgents.map(agent => (
                  <option key={agent.ID} value={agent.ID}>
                    {agent.agentName || 'Unnamed agent'} · {agent.ID}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Describe the requested action
              <textarea
                value={proposalDescription}
                onChange={(event) => {
                  setProposalDescription(event.target.value)
                  setAIProposalJSON('')
                }}
                maxLength={1500}
                placeholder="Describe the requested action, amount, currency, and business purpose."
                rows={5}
              />
            </label>
            <p className="operations-environment-note">
              Generating sends this description to SAP AI Core. Do not include credentials or unrelated personal data.
              The model creates a draft only; it cannot approve or execute requests.
              No sample proposal is used.
            </p>
            <p
              className={aiProviderStatus.error ? 'operation-error' : 'operations-environment-note'}
              role={aiProviderStatus.error ? 'alert' : 'status'}
              aria-live="polite"
            >
              {aiProviderStatus.loading
                ? 'Checking SAP AI Core configuration...'
                : aiProviderStatus.error
                  ? `AI Core status unavailable: ${aiProviderStatus.error}`
                  : aiProviderStatus.reason}
            </p>
            <label>
              <input
                type="checkbox"
                checked={proposalDataTransferConfirmed}
                onChange={(event) => setProposalDataTransferConfirmed(event.target.checked)}
              />
              I confirm this description may be sent to SAP AI Core for proposal generation.
            </label>
            <button
              type="button"
              disabled={
                running ||
                aiProviderStatus.loading ||
                !aiProviderStatus.configured ||
                !proposalAgentID ||
                !proposalDescription.trim() ||
                !proposalDataTransferConfirmed
              }
              onClick={generateProposalDraft}
            >
              Generate draft with SAP AI Core
            </button>
            <label>
              Draft preview (review before submission)
              <textarea
                value={aiProposalJSON}
                readOnly
                rows={12}
                placeholder="The generated proposal will appear here. No sample data is prefilled."
              />
            </label>
            <button
              type="button"
              disabled={running || !aiProposalJSON.trim()}
              onClick={submitProposalAndEvaluate}
            >
              {running ? 'Submitting and evaluating...' : 'Submit and evaluate'}
            </button>
          </section>
        )}

        {isAdministrator && (
          <section className="operation-card">
            <h2>Agent kill switch</h2>
            <label>
              Agent
              <select
                value={killSwitchAgentID}
                onChange={(event) => setKillSwitchAgentID(event.target.value)}
                disabled={agentCatalog.loading || Boolean(agentCatalog.error) || !agentCatalog.items.length}
              >
                <option value="">
                  {agentCatalog.loading
                    ? 'Loading agents...'
                    : agentCatalog.error
                      ? 'Agent list unavailable'
                      : agentCatalog.items.length
                        ? 'Select an agent'
                        : 'No agents available'}
                </option>
                {agentCatalog.items.map(agent => (
                  <option key={agent.ID} value={agent.ID}>
                    {agent.agentName || 'Unnamed agent'} · {agent.status || 'UNKNOWN'} · {agent.ID}
                  </option>
                ))}
              </select>
            </label>
            {agentCatalog.error && <span className="operation-error" role="alert">{agentCatalog.error}</span>}
            <label>
              Reason
              <input
                value={killSwitchReason}
                onChange={(event) => setKillSwitchReason(event.target.value)}
              />
            </label>
            <div className="operation-actions">
              <button
                type="button"
                className="reject-action"
                disabled={
                  running ||
                  !selectedKillSwitchAgent ||
                  String(selectedKillSwitchAgent.status).toUpperCase() !== 'ACTIVE' ||
                  !killSwitchReason.trim()
                }
                onClick={() => callAction('suspendAgent', {
                  agentID: killSwitchAgentID,
                  reason: killSwitchReason,
                })}
              >
                Suspend agent
              </button>
              <button
                type="button"
                disabled={
                  running ||
                  !selectedKillSwitchAgent ||
                  String(selectedKillSwitchAgent.status).toUpperCase() !== 'SUSPENDED' ||
                  !killSwitchReason.trim()
                }
                onClick={() => callAction('reactivateAgent', {
                  agentID: killSwitchAgentID,
                  reason: killSwitchReason,
                })}
              >
                Reactivate agent
              </button>
            </div>
          </section>
        )}

        {canManageApprovals && (
          <section className="operation-card">
            <h2>Approval decision · {pendingApprovalCount} pending</h2>
            <button
              type="button"
              disabled={running || approvalQueue.loading}
              onClick={approvalQueue.refresh}
            >
              Refresh approvals
            </button>
            {newApprovalNotice && (
              <p className="operations-environment-note" role="status" aria-live="polite">
                {newApprovalNotice}
              </p>
            )}
            <div className="operation-queue" aria-label="Assigned approvals">
              {orderedApprovalItems.map(approval => (
                <button
                  type="button"
                  className="operation-queue-item"
                  key={approval.ID}
                  onClick={() => {
                    setNewApprovalNotice('')
                    loadApprovalReview(approval.ID)
                  }}
                >
                  <strong>{approval.status} · {approval.ID}</strong>
                  <span>Request {approval.request_ID} · requester {approval.requestedBy}</span>
                </button>
              ))}
              {!approvalQueue.items.length && !approvalQueue.error && (
                <span>No approvals are assigned to your account.</span>
              )}
              {approvalQueue.error && <span role="alert">{approvalQueue.error}</span>}
            </div>
            <label>
              Approval ID
              <input
                value={approvalID}
                onChange={(event) => {
                  setApprovalID(event.target.value)
                  setApprovalReview(null)
                  setApprovalReviewError('')
                }}
              />
            </label>
            <button
              type="button"
              disabled={running || !approvalID.trim()}
              onClick={() => loadApprovalReview()}
            >
              Load request for review
            </button>
            {approvalReviewError && (
              <span className="operation-error" role="alert">{approvalReviewError}</span>
            )}
            {approvalReview && approvalReview.approvalID === approvalID && (
              <div className="approval-review" aria-live="polite">
                <h3>Request review</h3>
                <p><strong>Status:</strong> {approvalReview.approvalStatus}</p>
                <p><strong>Purpose:</strong> {approvalReview.purpose}</p>
                <p>
                  <strong>Purchase:</strong> {approvalReview.currency} {approvalReview.amount}
                </p>
                <p><strong>Agent:</strong> {approvalReview.agentName}</p>
                <p><strong>Requester:</strong> {approvalReview.requestedBy}</p>
                <p><strong>Assigned execution issuer:</strong> {approvalReview.assignedExecutionIssuer}</p>
                <p><strong>Policy:</strong> {approvalReview.policyDecision} · {approvalReview.policyReason}</p>
                <p><strong>Combined control:</strong> {approvalReview.controlDecision} · {approvalReview.controlReason}</p>
                <p>
                  <strong>Risk:</strong> {approvalReview.riskLevel} ({approvalReview.riskScore})
                  {approvalReview.riskFactors ? ` · ${approvalReview.riskFactors}` : ''}
                </p>
              </div>
            )}
            <label>
              Comments
              <input value={comments} onChange={(event) => setComments(event.target.value)} />
            </label>
            <div className="operation-actions">
              <button
                type="button"
                disabled={
                  running ||
                  !approvalID ||
                  approvalReview?.approvalID !== approvalID ||
                  approvalReview.approvalStatus !== 'PENDING'
                }
                onClick={() => callAction('approveApproval', {
                  approvalID,
                  approverID: signedInUser,
                  comments,
                })}
              >
                Approve
              </button>
              <button
                type="button"
                className="reject-action"
                disabled={
                  running ||
                  !approvalID ||
                  approvalReview?.approvalID !== approvalID ||
                  approvalReview.approvalStatus !== 'PENDING'
                }
                onClick={() => callAction('rejectApproval', {
                  approvalID,
                  approverID: signedInUser,
                  comments,
                })}
              >
                Reject
              </button>
            </div>
          </section>
        )}

        {isExecutionIssuer && (
          <section className="operation-card">
            <h2>Assigned requests · {executionIssuerQueue.items.length}</h2>
            <button
              type="button"
              disabled={running || executionIssuerQueue.loading}
              onClick={executionIssuerQueue.refresh}
            >
              Refresh approvals
            </button>
            <div className="operation-queue" aria-label="Requests assigned to this issuer">
              {executionIssuerQueue.items.map(item => (
                item.workflowStatus === 'WAITING_FOR_APPROVAL'
                  ? (
                    <div className="operation-queue-item" key={item.requestID}>
                      <strong>WAITING FOR APPROVAL MANAGER</strong>
                      <span>Request {item.requestID} · requester {item.requestedBy}</span>
                      <span>{item.actionType} · {item.currency} {item.amount}</span>
                      <span>Execution authorization will be available after approval.</span>
                    </div>
                  )
                  : (
                    <button
                      type="button"
                      className="operation-queue-item"
                      key={item.requestID}
                      disabled={running}
                      aria-pressed={
                        requestID === item.requestID &&
                        (executionApprovalID || '') === (item.approvalID || '')
                      }
                      onClick={() => {
                        setApprovalID(item.approvalID || '')
                        setRequestID(item.requestID)
                        setReceipt('')
                        setResult(null)
                      }}
                    >
                      <strong>
                        {item.approvalID
                          ? `PENDING · ${item.approvalID}`
                          : 'PENDING · NO APPROVAL REQUIRED'}
                      </strong>
                      <span>Request {item.requestID} · requester {item.requestedBy}</span>
                      {!item.canAuthorize && (
                        <span className="operation-error" role="alert">{item.reason}</span>
                      )}
                    </button>
                  )
              ))}
              {!executionIssuerQueue.items.length && !executionIssuerQueue.error && (
                <span>No requests are assigned to your account.</span>
              )}
              {executionIssuerQueue.error && (
                <span className="operation-error" role="alert">{executionIssuerQueue.error}</span>
              )}
            </div>
          </section>
        )}

        {canExecute && (
          <section className="operation-card">
            <h2>Execution authorization</h2>
            <div className="operation-queue" aria-label="Your authorized requests">
              {executionQueue.items.map(authorization => (
                <button
                  type="button"
                  className="operation-queue-item"
                  key={authorization.ID}
                  onClick={() => {
                    setRequestID(authorization.request_ID)
                    setReceipt('')
                  }}
                >
                  <strong>{authorization.status} · {authorization.authorizationType}</strong>
                  <span>Request {authorization.request_ID}</span>
                </button>
              ))}
              {!executionQueue.items.length && !executionQueue.error && (
                <span>No authorized requests are assigned to your account.</span>
              )}
              {executionQueue.error && <span role="alert">{executionQueue.error}</span>}
            </div>
            <label>
              Approval ID
              <input
                value={executionApprovalID}
                onChange={(event) => {
                  setApprovalID(event.target.value)
                  setReceipt('')
                }}
              />
            </label>
            <label>
              Request ID
              <input
                value={requestID}
                onChange={(event) => {
                  setRequestID(event.target.value)
                  setReceipt('')
                }}
              />
            </label>
            <div className="operation-actions">
              <button
                type="button"
                disabled={running || !executionApprovalID}
                onClick={() => callAction('authorizeExecution', { approvalID: executionApprovalID })}
              >
                Authorize approval
              </button>
              <button
                type="button"
                disabled={running || !requestID}
                onClick={() => callAction('authorizeRequestExecution', { requestID })}
              >
                Authorize request
              </button>
            </div>
            <label>
              Authorization receipt
              <textarea
                value={receipt}
                onChange={(event) => setReceipt(event.target.value)}
                rows={5}
                placeholder="Paste the signed receipt returned by authorization"
              />
            </label>
            <button
              type="button"
              disabled={running || !requestID || !receipt.trim()}
              onClick={() => callAction('executeAtSAP', { requestID, receipt })}
            >
              {running ? 'Executing in simulator...' : 'Execute at SAP simulator'}
            </button>
          </section>
        )}

        {canConsumeReceipts && (
          <section className="operation-card">
            <h2>Receipt consumption</h2>
            <h3>Incoming authorization receipts · {pendingReceiptCount} pending</h3>
            <button
              type="button"
              onClick={receiptInboxQueue.refresh}
              disabled={receiptInboxQueue.loading}
            >
              {receiptInboxQueue.loading ? 'Loading inbox...' : 'Refresh inbox'}
            </button>
            <div className="operation-queue" aria-label="Pending authorization receipts">
              {receiptInboxQueue.items.map(item => (
                item.canConsume
                  ? (
                    <button
                      type="button"
                      className="operation-queue-item"
                      key={item.inboxID}
                      aria-label={`Select receipt for request ${item.requestID}`}
                      aria-pressed={receipt === item.receipt}
                      onClick={() => setReceipt(item.receipt)}
                    >
                      <strong>{item.status} · {item.requestID}</strong>
                      <span>{item.actionType} · {item.authorizationType}</span>
                      <span>From {item.sourceIssuer} · expires {formatDate(item.expiresAt)}</span>
                    </button>
                  )
                  : (
                    <div className="operation-queue-item" key={item.inboxID}>
                      <strong>{item.status} · {item.requestID}</strong>
                      <span>{item.reason}</span>
                    </div>
                  )
              ))}
              {!receiptInboxQueue.items.length && !receiptInboxQueue.error && (
                <span>No pending authorization receipts.</span>
              )}
              {receiptInboxQueue.error && <span role="alert">{receiptInboxQueue.error}</span>}
            </div>
            <div className="operation-queue" aria-label="Your consumed receipts">
              {receiptQueue.items.map(consumption => (
                <div className="operation-queue-item" key={consumption.ID}>
                  <strong>{consumption.consumptionStatus}</strong>
                  <span>Request {consumption.request_ID} · {formatDate(consumption.consumedAt)}</span>
                </div>
              ))}
              {!receiptQueue.items.length && !receiptQueue.error && (
                <span>No receipt records belong to your account yet.</span>
              )}
              {receiptQueue.error && <span role="alert">{receiptQueue.error}</span>}
            </div>
            <label>
              Authorization receipt
              <textarea
                value={receipt}
                onChange={(event) => setReceipt(event.target.value)}
                rows={8}
              />
            </label>
            <button
              type="button"
              disabled={running || !receipt.trim()}
              onClick={() => callAction('consumeAuthorizationReceipt', { receipt })}
            >
              Consume receipt
            </button>
          </section>
        )}

        {result && (
          <section className={`operation-card operation-result ${result.ok ? 'operation-success' : 'operation-failure'}`}>
            <h2>Action result</h2>
            <p>
              <strong>
                {result.status ? `HTTP ${result.status}` : 'Request failed'}
                {` · ${result.ok ? 'Completed' : 'Not completed'}`}
              </strong>
            </p>
            <pre>{JSON.stringify(result.body, null, 2)}</pre>
          </section>
        )}
      </div>
    </div>
  )
}

function SettingsPage({ signedInUser, userRoles = [], onLogout }) {
  const role = getRoleLabel(signedInUser, userRoles)
  const authentication = IS_LOCAL_DEVELOPMENT
    ? 'Local development Basic authentication'
    : 'Configured by the deployment; not verified in this workspace'
  const backend = IS_LOCAL_DEVELOPMENT
    ? 'Local CAP backend'
    : 'Configured CAP deployment'
  const environment = IS_LOCAL_DEVELOPMENT
    ? 'Local development'
    : 'Production-optimized build; deployment target unverified'

  return (
    <div className="settings-page">
      <section className="page-heading">
        <div>
          <p className="eyebrow">ACCOUNT CONFIGURATION</p>
          <h1>Settings</h1>
          <span>Account and workspace connection information</span>
        </div>
      </section>

      <div className="settings-grid">
        <section className="settings-card">
          <h2>Current account</h2>
          <dl>
            <div>
              <dt>Username</dt>
              <dd>{signedInUser ?? 'Not signed in'}</dd>
            </div>
            <div>
              <dt>Role</dt>
              <dd>{role}</dd>
            </div>
            <div>
              <dt>Authentication</dt>
              <dd>{authentication}</dd>
            </div>
          </dl>
          <button className="settings-danger-button" type="button" onClick={onLogout}>
            Sign out
          </button>
        </section>

        <section className="settings-card">
          <h2>Workspace connection</h2>
          <dl>
            <div>
              <dt>Backend</dt>
              <dd>{backend}</dd>
            </div>
            <div>
              <dt>CAP service</dt>
              <dd>/odata/v4/control-tower</dd>
            </div>
            <div>
              <dt>Environment</dt>
              <dd>{environment}</dd>
            </div>
            <div>
              <dt>Data mode</dt>
              <dd>
                {IS_LOCAL_DEVELOPMENT
                  ? 'Local SQLite data; SAP execution is simulated'
                  : 'Operational source depends on deployment configuration'}
              </dd>
            </div>
            <div>
              <dt>Refresh interval</dt>
              <dd>30 seconds</dd>
            </div>
          </dl>
        </section>

        <section className="settings-card settings-wide-card">
          <h2>Operational notice</h2>
          <p>
            These development credentials and mock roles are for local testing only.
            Production use requires OIDC/IAM, managed secrets, TLS and a production database.
          </p>
        </section>
      </div>
    </div>
  )
}

function PersonalOverviewPage({ signedInUser, userRoles = [], onOpenOperations }) {
  const role = getRoleLabel(signedInUser, userRoles)
  const operationRoles = userRoles.filter(roleName =>
    OPERATIONS_ROLES.includes(roleName)
  )

  const roleGuidance = {
    Requester: 'Submit and evaluate your own action requests.',
    ApprovalManager: 'Review only approval requests assigned to your account.',
    ExecutionIssuer: 'Work only with authorization records assigned to your account.',
    ReceiptConsumer: 'View and consume only your own receipt records.',
  }

  return (
    <div className="personal-overview">
      <section className="page-heading">
        <div>
          <div className="eyebrow">PERSONAL CONTROLTOWER WORKSPACE</div>
          <h1>Welcome</h1>
          <p>Your workspace contains only account and role-specific information.</p>
        </div>
      </section>

      <section className="personal-overview-card">
        <h2>{signedInUser}</h2>
        <p>Assigned role: {role}</p>
        {operationRoles.length > 0 ? (
          <>
            <p>{operationRoles.map(roleName => roleGuidance[roleName]).join(' ')}</p>
            <button type="button" className="refresh-button" onClick={onOpenOperations}>
              Open Operations
            </button>
          </>
        ) : (
          <p>No operational role is assigned. Contact an administrator if you need access.</p>
        )}
      </section>
    </div>
  )
}

function MasterTrackerPage() {
  const projectStatus = [
    ['Canonical workspace: phase20-race-resistant', 'active'],
    ['End-to-end local governance lifecycle', 'implemented'],
    ['Production SAP and OIDC target integration', 'pending external'],
  ]

  const completionStages = [
    ['CAP policy, risk and approval workflows', 'Implemented'],
    ['Role-based public authorization', 'Implemented'],
    ['Receipt binding and replay protection', 'Implemented'],
    ['React governance dashboard', 'Implemented'],
    ['SAP execution boundary', 'Local simulator verified; real ABAP/RAP pending'],
    ['OIDC/IAM production authentication', 'Pending external identity platform'],
    ['BTP MTA deployment verification', 'Deferred; requires approved build environment'],
  ]

  const masterPhases = [
    ['01-05', 'Repository, model, database and request gateway', 'Implemented'],
    ['06-08', 'Policy, risk and human approval', 'Implemented'],
    ['09', 'Fingerprint and signed receipt security', 'Implemented'],
    ['10-13', 'Business enforcement and runtime execution', 'Local simulator; real SAP pending'],
    ['14-15', 'Audit ledger and agent suspension', 'Partial'],
    ['16', 'Generative AI integration', 'Structured proposal adapter verified; external LLM pending'],
    ['17', 'Role-aware React dashboard', 'Implemented'],
    ['18-19', 'Security, concurrency and reliability testing', 'Implemented locally'],
    ['20', 'Deployment and handover documentation', 'Local docs complete; BTP deployment deferred'],
  ]

  const milestones = [
    ['E2E-01', 'Request creation and policy evaluation', 'PASS locally'],
    ['E2E-02', 'Risk and combined control evaluation', 'PASS locally'],
    ['E2E-03', 'Manager approval and transaction binding', 'PASS locally'],
    ['E2E-04', 'Execution authorization receipt', 'PASS locally'],
    ['E2E-05', 'Receipt consumption and replay rejection', 'PASS locally'],
    ['SEC-01', 'Unprivileged approval rejected', 'PASS locally'],
    ['SEC-02', 'Unprivileged execution rejected', 'PASS locally'],
    ['SEC-03', 'Unprivileged receipt consumption rejected', 'PASS locally'],
    ['DB-01', 'SQLite integrity verification', 'PASS locally'],
  ]

  const history = [
    ['End-to-end workflow', 'PASS'],
    ['Replay protection', 'PASS'],
    ['Concurrency isolated test', 'PASS'],
    ['Role enforcement negative tests', 'PASS'],
    ['Frontend lint and build', 'PASS'],
    ['CAP model compilation', 'PASS'],
  ]

  return (
    <div className="master-tracker">
      <h1>CONTROLTOWER AI - Master Progress Tracker</h1>

      <section className="tracker-section">
        <h2>Project status</h2>
        {projectStatus.map(([label, status]) => (
          <div className="tracker-status-row" key={label}>
            <span className={status === 'active' ? 'tracker-alert' : ''}>{label}</span>
          </div>
        ))}
      </section>

      <div className="tracker-divider" />

      <section className="tracker-section">
        <h2>Project completion stages</h2>
        <div className="tracker-table">
          {completionStages.map(([stage, status]) => (
            <div className="tracker-table-row" key={stage}>
              <span>{stage}</span>
              <strong className={status.startsWith('In progress') ? 'tracker-in-progress' : status.startsWith('Implemented') ? 'tracker-complete' : 'tracker-pending'}>
                {status}
              </strong>
            </div>
          ))}
        </div>
      </section>

      <div className="tracker-divider" />

      <section className="tracker-section">
        <h2>L1 Master phase tracker</h2>
        <div className="tracker-table">
          {masterPhases.map(([phase, description, status]) => (
            <div className="tracker-table-row" key={phase}>
              <strong className="tracker-phase">{phase}</strong>
              <span>{description}</span>
              <strong className={status.startsWith('Implemented') ? 'tracker-complete' : status.startsWith('In progress') ? 'tracker-in-progress' : 'tracker-pending'}>
                {status}
              </strong>
            </div>
          ))}
        </div>
      </section>

      <div className="tracker-divider" />

      <section className="tracker-section">
        <h2>L2. Detailed current milestone</h2>
        <div className="tracker-table">
          {milestones.map(([step, task, status]) => (
            <div className="tracker-table-row" key={step}>
              <strong className="tracker-phase">{step}</strong>
              <span>{task}</span>
              <strong className={status.startsWith('PASS') ? 'tracker-pass' : 'tracker-pending'}>
                {status}
              </strong>
            </div>
          ))}
        </div>
      </section>

      <div className="tracker-divider" />

      <section className="tracker-section">
        <h2>L3. Historical test results</h2>
        <div className="tracker-history">
          {history.map(([suite, result]) => (
            <div className="tracker-history-row" key={suite}>
              <span>{suite}</span>
              <strong>{result}</strong>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}

function DemoAgentSetupPage({ authCredentials }) {
  const setupCatalog = useEntityQueue(
    'DemoAgentSetups?$select=ID,currency,allowFrom,allowTo,approvalFrom,approvalTo,denyFrom,denyTo,status,agent_ID,createdAt&$orderby=createdAt desc',
    true,
    authCredentials,
    30000
  )
  const [currency, setCurrency] = useState('')
  const [ranges, setRanges] = useState({
    allowFrom: '',
    allowTo: '',
    approvalFrom: '',
    approvalTo: '',
    denyFrom: '',
    denyTo: '',
  })
  const [selectedSetupID, setSelectedSetupID] = useState(null)
  const [creating, setCreating] = useState(false)
  const [provisioning, setProvisioning] = useState(false)
  const [formError, setFormError] = useState('')
  const [agentError, setAgentError] = useState('')
  const [message, setMessage] = useState('')
  const [result, setResult] = useState(null)
  const currencySymbols = { INR: '₹', USD: '$', AED: 'AED' }
  const selectedSetup = setupCatalog.items.find(
    setup => setup.ID === (selectedSetupID ?? setupCatalog.items[0]?.ID)
  )

  const formatAmount = (value, selectedCurrency) => {
    const symbol = currencySymbols[selectedCurrency] || selectedCurrency
    return `${symbol} ${Number(value).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`
  }
  const formatRange = (from, to, selectedCurrency) =>
    `${formatAmount(from, selectedCurrency)} to ${
      to == null ? 'above' : formatAmount(to, selectedCurrency)
    }`

  const createSetup = async (event) => {
    event.preventDefault()
    setCreating(true)
    setFormError('')
    setResult(null)
    setMessage('')
    try {
      const response = await fetch('/odata/v4/control-tower/createDemoAgentLimitSetup', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...await getRequestAuthHeaders(authCredentials),
        },
        body: JSON.stringify({
          currency,
          allowFrom: Number(ranges.allowFrom),
          allowTo: Number(ranges.allowTo),
          approvalFrom: Number(ranges.approvalFrom),
          approvalTo: Number(ranges.approvalTo),
          denyFrom: Number(ranges.denyFrom),
          denyTo: ranges.denyTo.trim() ? Number(ranges.denyTo) : null,
        }),
      })
      const envelope = await response.json()
      if (!response.ok) {
        throw new Error(envelope.error?.message || `Limit setup failed with HTTP ${response.status}`)
      }

      const value = envelope.value ?? envelope
      if (!value.setupID || value.status !== 'DRAFT') {
        throw new Error('Limit setup returned an incomplete result')
      }
      setCurrency('')
      setRanges({
        allowFrom: '',
        allowTo: '',
        approvalFrom: '',
        approvalTo: '',
        denyFrom: '',
        denyTo: '',
      })
      setSelectedSetupID(value.setupID)
      setMessage('Demo limits saved. Select this setup in Hosted demo agent and provision it when ready.')
      setupCatalog.refresh()
    } catch (createError) {
      setFormError(createError.message || 'Unable to save the demo limits')
    } finally {
      setCreating(false)
    }
  }

  const provision = async () => {
    if (!selectedSetup) return
    setProvisioning(true)
    setAgentError('')
    setResult(null)
    setMessage('')
    try {
      const response = await fetch('/odata/v4/control-tower/provisionDemoAgentLimitSetup', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...await getRequestAuthHeaders(authCredentials),
        },
        body: JSON.stringify({ setupID: selectedSetup.ID }),
      })
      const envelope = await response.json()
      if (!response.ok) {
        throw new Error(envelope.error?.message || `Agent provisioning failed with HTTP ${response.status}`)
      }

      const value = envelope.value ?? envelope
      if (!value.agentID || value.status !== 'PROVISIONED') {
        throw new Error('Agent provisioning returned an incomplete result')
      }
      setResult(value)
      setupCatalog.refresh()
    } catch (provisionError) {
      setAgentError(provisionError.message || 'Unable to provision the selected demo agent')
    } finally {
      setProvisioning(false)
    }
  }

  return (
    <div className="operations-grid agent-setup-grid">
      <section className="operation-card agent-setup-card">
        <h2>Create demo limits</h2>
        <p>
          Set one inclusive range for each decision. Ranges cannot overlap;
          amounts outside every range are denied. The final deny range can be
          open-ended.
        </p>
        <form className="agent-setup-form" onSubmit={createSetup}>
          <label>
            Currency
            <select
              required
              value={currency}
              onChange={event => setCurrency(event.target.value)}
            >
              <option value="">Choose currency</option>
              <option value="INR">INR · ₹</option>
              <option value="USD">USD · $</option>
              <option value="AED">AED</option>
            </select>
          </label>
          {[
            { name: 'Allowed', from: 'allowFrom', to: 'allowTo', requiredTo: true },
            { name: 'Approval required', from: 'approvalFrom', to: 'approvalTo', requiredTo: true },
            { name: 'Denied', from: 'denyFrom', to: 'denyTo', requiredTo: false },
          ].map(range => (
            <div className="agent-setup-range" key={range.name}>
              <h3>{range.name}</h3>
              <div className="agent-setup-range-fields">
                <label>
                  From
                  <span className="agent-amount-input">
                    <span>{currencySymbols[currency]}</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      value={ranges[range.from]}
                      onChange={event => setRanges(values => ({
                        ...values,
                        [range.from]: event.target.value,
                      }))}
                    />
                  </span>
                </label>
                <label>
                  Through {range.requiredTo ? '' : '(optional)'}
                  <span className="agent-amount-input">
                    <span>{currencySymbols[currency]}</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      required={range.requiredTo}
                      placeholder={range.requiredTo ? '' : 'No upper limit'}
                      value={ranges[range.to]}
                      onChange={event => setRanges(values => ({
                        ...values,
                        [range.to]: event.target.value,
                      }))}
                    />
                  </span>
                </label>
              </div>
            </div>
          ))}
          {formError && <span className="operation-error" role="alert">{formError}</span>}
          {message && <p className="operation-success" role="status">{message}</p>}
          <button type="submit" disabled={creating}>
            {creating ? 'Saving limits...' : 'Create limit setup'}
          </button>
        </form>
      </section>

      <section className="operation-card agent-setup-card">
        <h2>Hosted demo agent</h2>
        <p>
          Select a saved setup, then provision its simulator agent, permission,
          and policy. This is a simulator; it does not connect to SAP or an AI
          provider.
        </p>
        {setupCatalog.loading && <p>Loading saved demo limits...</p>}
        {setupCatalog.error && (
          <span className="operation-error" role="alert">
            Could not load saved demo limits: {setupCatalog.error}
          </span>
        )}
        <label>
          Saved demo limits
          <select
            value={selectedSetupID ?? setupCatalog.items[0]?.ID ?? ''}
            onChange={event => {
              setSelectedSetupID(event.target.value)
              setResult(null)
              setAgentError('')
            }}
            disabled={setupCatalog.loading || setupCatalog.items.length === 0}
          >
            <option value="">Select a limit setup</option>
            {setupCatalog.items.map(setup => (
              <option value={setup.ID} key={setup.ID}>
                {setup.currency} · {setup.status} · allow to {formatAmount(setup.allowTo, setup.currency)}
              </option>
            ))}
          </select>
        </label>
        {selectedSetup && (
          <div className="operation-queue-item">
            <strong>{selectedSetup.currency} demo limits · {selectedSetup.status}</strong>
            <span>Allow: {formatRange(selectedSetup.allowFrom, selectedSetup.allowTo, selectedSetup.currency)}</span>
            <span>Approval: {formatRange(selectedSetup.approvalFrom, selectedSetup.approvalTo, selectedSetup.currency)}</span>
            <span>Deny: {formatRange(selectedSetup.denyFrom, selectedSetup.denyTo, selectedSetup.currency)}</span>
            {selectedSetup.agent_ID && <span>Agent ID: {selectedSetup.agent_ID}</span>}
          </div>
        )}
        {agentError && <span className="operation-error" role="alert">{agentError}</span>}
        {result && (
          <p className="operation-success" role="status">
            {result.alreadyProvisioned ? 'Demo agent is active and verified.' : 'Demo agent provisioned.'}
            {' '}{result.agentName} · {result.currency} policy.
          </p>
        )}
        <button
          type="button"
          onClick={provision}
          disabled={provisioning || !selectedSetup || selectedSetup.status === 'PROVISIONING'}
        >
          {provisioning
            ? 'Provisioning...'
            : selectedSetup?.status === 'PROVISIONING'
              ? 'Provisioning in progress...'
            : selectedSetup?.status === 'PROVISIONED'
              ? 'Verify selected setup'
              : 'Provision selected setup'}
        </button>
      </section>
    </div>
  )
}

function Metric({ icon: Icon, label, value, note, valueClassName = '' }) {
  return (
    <div className="metric-card">
      <div className="metric-top">
        <span>{label}</span><Icon size={19} />
      </div>
      <strong className={valueClassName}>{value}</strong>
      <small>{note}</small>
    </div>
  )
}

function Resilience({ label, detail }) {
  return (
    <div className="resilience-row">
      <CheckCircle2 size={16} />
      <div><strong>{label}</strong><small>{detail}</small></div>
    </div>
  )
}

function SecurityChecksPage({
  checks,
  generatedAt,
  reportAvailable,
  authCredentials,
  isAdministrator,
  onRefresh,
  refreshing,
}) {
  const [filter, setFilter] = useState('ALL')
  const [search, setSearch] = useState('')
  const [monitorRunning, setMonitorRunning] = useState(false)
  const [monitorMessage, setMonitorMessage] = useState('')
  const [monitorError, setMonitorError] = useState('')

  const runMonitor = async () => {
    setMonitorRunning(true)
    setMonitorMessage('')
    setMonitorError('')
    try {
      const response = await fetch('/odata/v4/control-tower/runSecurityMonitor', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...await getRequestAuthHeaders(authCredentials, 'POST'),
        },
        body: JSON.stringify({}),
      })
      const payload = await response.json()
      if (!response.ok) {
        throw new Error(payload.error?.message || `Security monitor failed with HTTP ${response.status}`)
      }

      const result = payload.value ?? payload
      setMonitorMessage(
        `${result.overallStatus}: ${result.passed}/${result.total} checks passed; ${result.failed} failed.`
      )
      await onRefresh()
    } catch (error) {
      setMonitorError(error.message)
    } finally {
      setMonitorRunning(false)
    }
  }

  const passed = checks.filter(check => check.status === 'PASS').length
  const failed = checks.filter(check => check.status === 'FAIL').length

  const filteredChecks = checks.filter(check => {
    const matchesFilter = filter === 'ALL' || check.status === filter
    const term = search.trim().toLowerCase()
    const matchesSearch =
      !term ||
      check.name.toLowerCase().includes(term) ||
      check.detail.toLowerCase().includes(term)

    return matchesFilter && matchesSearch
  })

  const filters = [
    { label: 'All controls', value: 'ALL', count: checks.length },
    { label: 'Passed', value: 'PASS', count: passed },
    { label: 'Failed', value: 'FAIL', count: failed },
  ]

  return (
    <div className="security-page">
      <section className="page-heading security-page-heading">
        <div>
          <div className="eyebrow">CONTROLTOWER AI / GOVERNANCE</div>
          <h1>Security Checks</h1>
          <p>
            {reportAvailable
              ? 'Live verification results from the CONTROLTOWER security monitor.'
              : 'Current control results are unavailable because no security-monitor report has been generated.'}
          </p>
        </div>
        <button
          className="refresh-button"
          onClick={onRefresh}
          disabled={refreshing}
        >
          <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
          {refreshing ? 'Refreshing...' : 'Refresh checks'}
        </button>
        {isAdministrator && (
          <button
            className="refresh-button"
            onClick={runMonitor}
            disabled={monitorRunning}
          >
            <ShieldCheck size={16} />
            {monitorRunning ? 'Running security tests...' : 'Run security tests'}
          </button>
        )}
      </section>
      {monitorMessage && <p role="status" aria-live="polite">{monitorMessage}</p>}
      {monitorError && <p className="operation-error" role="alert">{monitorError}</p>}

      <section className="security-summary-grid">
        <div className="security-summary-card">
          <div className="security-summary-icon total"><ListChecks size={20} /></div>
          <span>Total controls</span>
          <strong>{checks.length}</strong>
          <small>{reportAvailable ? 'Monitored security controls' : 'No report available'}</small>
        </div>

        <div className="security-summary-card">
          <div className="security-summary-icon passed"><CheckCircle2 size={20} /></div>
          <span>Passed controls</span>
          <strong>{passed}</strong>
          <small>{reportAvailable ? 'Successful verification results' : 'Awaiting a report'}</small>
        </div>

        <div className="security-summary-card">
          <div className="security-summary-icon failed"><AlertTriangle size={20} /></div>
          <span>Failed controls</span>
          <strong>{failed}</strong>
          <small>{reportAvailable ? 'Controls requiring investigation' : 'No controls evaluated'}</small>
        </div>
      </section>

      <section className="panel security-controls-panel">
        <div className="panel-heading">
          <div>
            <h3>Control verification results</h3>
            <p>
              {reportAvailable
                ? 'Individual checks from the latest security-monitor report'
                : 'No checks have been evaluated; unavailable data is not counted as a failure.'}
            </p>
          </div>
          <span className="count-pill">
            {reportAvailable ? `${filteredChecks.length} RESULTS` : 'UNAVAILABLE'}
          </span>
        </div>

        {reportAvailable && (
          <div className="security-toolbar">
            <div className="security-search">
              <Search size={17} />
              <input
                type="search"
                placeholder="Search controls or verification details..."
                value={search}
                onChange={event => setSearch(event.target.value)}
              />
            </div>

            <div className="security-filter-group">
              {filters.map(item => (
                <button
                  type="button"
                  key={item.value}
                  className={`security-filter-button ${filter === item.value ? 'selected' : ''}`}
                  onClick={() => setFilter(item.value)}
                >
                  {item.label}
                  <span>{item.count}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="security-checks-grid">
          {filteredChecks.map((check, index) => {
            const isPassed = check.status === 'PASS'

            return (
              <article
                className={`security-check-card ${isPassed ? 'check-passed' : 'check-failed'}`}
                key={check.name}
              >
                <div className="security-check-card-top">
                  <div className={`security-check-icon ${isPassed ? 'passed' : 'failed'}`}>
                    {isPassed
                      ? <CheckCircle2 size={20} />
                      : <AlertTriangle size={20} />}
                  </div>
                  <span className={`security-result-label ${isPassed ? 'passed' : 'failed'}`}>
                    {check.status}
                  </span>
                </div>

                <div className="security-check-number">
                  CONTROL {String(index + 1).padStart(2, '0')}
                </div>

                <h4>{check.name.replaceAll('_', ' ')}</h4>
                <p>{check.detail || 'No additional verification details provided.'}</p>

                <div className="security-check-footer">
                  <ShieldCheck size={14} />
                  <span>Security monitor verification</span>
                </div>
              </article>
            )
          })}

          {!reportAvailable ? (
            <div className="security-unavailable">
              <AlertTriangle size={20} />
              <div>
                <strong>Security monitoring report unavailable</strong>
                <span>Generate or restore a monitor report to see current control results.</span>
              </div>
            </div>
          ) : filteredChecks.length === 0 && (
            <div className="security-empty">
              <Search size={25} />
              <strong>No matching controls found</strong>
              <span>Try another search term or filter.</span>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setSearch('')
                  setFilter('ALL')
                }}
              >
                Clear filters
              </button>
            </div>
          )}
        </div>

        <div className="security-report-footer">
          {reportAvailable ? (
            <>
              <span><Clock3 size={14} /> Latest report: {formatDate(generatedAt)}</span>
              <span>{passed} passed / {failed} failed</span>
            </>
          ) : (
            <span>No report generated; no controls are marked passed or failed.</span>
          )}
        </div>
      </section>
    </div>
  )
}

function KeyManagementPage({ keyData, onRefresh, refreshing }) {
  const [filter, setFilter] = useState('ALL')

  const registeredKeys = keyData?.keys ?? []
  const activeKeys = registeredKeys.filter(key => key.status === 'ACTIVE')
  const verifyOnlyKeys = registeredKeys.filter(key => key.status === 'VERIFY_ONLY')
  const revokedKeys = registeredKeys.filter(key => key.status === 'REVOKED')

  const filteredKeys = registeredKeys.filter(key =>
    filter === 'ALL' || key.status === filter
  )

  const statusFilters = [
    { label: 'All keys', value: 'ALL', count: registeredKeys.length },
    { label: 'Active', value: 'ACTIVE', count: activeKeys.length },
    { label: 'Verify only', value: 'VERIFY_ONLY', count: verifyOnlyKeys.length },
    { label: 'Revoked', value: 'REVOKED', count: revokedKeys.length },
  ]

  return (
    <div className="key-management-page">
      <section className="page-heading">
        <div>
          <div className="eyebrow">CONTROLTOWER AI / CRYPTOGRAPHIC SECURITY</div>
          <h1>Key Management</h1>
          <p>Monitor signing-key lifecycle and persistent registry status.</p>
        </div>

        <button className="refresh-button" onClick={onRefresh} disabled={refreshing}>
          <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
          {refreshing ? 'Refreshing...' : 'Refresh keys'}
        </button>
      </section>

      {!keyData?.available && (
        <div className="key-warning">
          <AlertTriangle size={18} />
          Signing-key registry is unavailable. Key information cannot be verified.
        </div>
      )}

      <section className="key-summary-grid">
        <div className="key-summary-card">
          <span className="key-summary-icon active"><KeyRound size={20} /></span>
          <small>Active signing keys</small>
          <strong>{activeKeys.length}</strong>
          <span>Currently selected signer</span>
        </div>

        <div className="key-summary-card">
          <span className="key-summary-icon verify"><ShieldCheck size={20} /></span>
          <small>Verify-only keys</small>
          <strong>{verifyOnlyKeys.length}</strong>
          <span>Not selected for new signing</span>
        </div>

        <div className="key-summary-card">
          <span className="key-summary-icon revoked"><LockKeyhole size={20} /></span>
          <small>Revoked keys</small>
          <strong>{revokedKeys.length}</strong>
          <span>Revoked in the key registry</span>
        </div>

        <div className="key-summary-card">
          <span className="key-summary-icon total"><Database size={20} /></span>
          <small>Registered keys</small>
          <strong>{registeredKeys.length}</strong>
          <span>Total registry entries</span>
        </div>
      </section>

      <section className="panel key-inventory-panel">
        <div className="panel-heading">
          <div>
            <h3>Signing key inventory</h3>
            <p>Live records from the persistent key registry</p>
          </div>
          <span className="count-pill">{filteredKeys.length} KEYS</span>
        </div>

        <div className="key-filter-group">
          {statusFilters.map(item => (
            <button
              type="button"
              key={item.value}
              className={`key-filter-button ${filter === item.value ? 'selected' : ''}`}
              onClick={() => setFilter(item.value)}
            >
              {item.label}
              <span>{item.count}</span>
            </button>
          ))}
        </div>

        <div className="key-inventory-list">
          {filteredKeys.map(key => {
            const isActive = key.status === 'ACTIVE'
            const isRevoked = key.status === 'REVOKED'

            return (
              <article className="key-inventory-card" key={key.keyID}>
                <div className={`key-inventory-icon ${isActive ? 'active' : isRevoked ? 'revoked' : 'verify'}`}>
                  {isRevoked
                    ? <LockKeyhole size={21} />
                    : <KeyRound size={21} />}
                </div>

                <div className="key-inventory-details">
                  <div className="key-inventory-title">
                    <h4>{key.keyID}</h4>
                    <span className={`key-status-pill ${key.status.toLowerCase().replace('_', '-')}`}>
                      {key.status.replace('_', ' ')}
                    </span>
                  </div>

                  <p>
                    {isActive
                      ? 'Currently configured as the active signing key.'
                      : isRevoked
                        ? 'This key has been revoked and must not be accepted.'
                        : 'Verification-only registry entry; not the active signer.'}
                  </p>

                  <div className="key-dates">
                    <span>Created: {formatDate(key.createdAt)}</span>
                    {isRevoked && (
                      <span>Revoked: {formatDate(key.revokedAt)}</span>
                    )}
                  </div>
                </div>
              </article>
            )
          })}

          {filteredKeys.length === 0 && (
            <div className="key-empty">
              No keys found in this category.
            </div>
          )}
        </div>
      </section>

      <section className="key-active-panel">
        <div className="key-active-icon"><ShieldCheck size={25} /></div>
        <div>
          <span>ACTIVE SIGNING KEY IDENTIFIER</span>
          <h3>{keyData?.activeKeyID ?? 'Unavailable'}</h3>
          <p>
            This identifier is read from RegistrySettings.
            Private-key material is never returned by this dashboard endpoint.
          </p>
        </div>
        <span className="key-readonly-badge">
          <LockKeyhole size={13} /> READ ONLY
        </span>
      </section>

      <div className="key-security-note">
        <ShieldCheck size={18} />
        <div>
          <strong>Key registry protection</strong>
          <p>
            This dashboard only displays registry metadata. Key activation,
            revocation and private-key operations remain outside the frontend.
          </p>
        </div>
      </div>
    </div>
  )
}


function AuditCheckpointsPage({ checkpointData, onRefresh, refreshing }) {
  const [filter, setFilter] = useState('ALL')

  const history = checkpointData?.history ?? []
  const latest = checkpointData?.latest ?? null

  const validCount = history.filter(
    item => item.chainStatus === 'VALID'
  ).length

  const invalidCount = history.filter(
    item => item.chainStatus !== 'VALID'
  ).length

  const filteredHistory = history.filter(item =>
  filter === 'ALL' ||
  (filter === 'VALID' && item.chainStatus === 'VALID') ||
  (filter === 'OTHER' && item.chainStatus !== 'VALID')
)

  return (
    <div className="audit-page">
      <section className="page-heading">
        <div>
          <div className="eyebrow">CONTROLTOWER AI / AUDIT INTEGRITY</div>
          <h1>Audit Checkpoints</h1>
          <p>Review signed simulator and receipt audit events.</p>
        </div>

        <button
          className="refresh-button"
          onClick={onRefresh}
          disabled={refreshing}
        >
          <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
          {refreshing ? 'Refreshing...' : 'Refresh checkpoints'}
        </button>
      </section>

      {!checkpointData?.available && (
        <div className="key-warning">
          <AlertTriangle size={18} />
          Checkpoint directory is unavailable.
        </div>
      )}
      {checkpointData?.verificationError && (
        <div className="key-warning" role="alert">
          <AlertTriangle size={18} />
          {checkpointData.verificationError}
        </div>
      )}

      <section className="audit-summary-grid">
        <div className="audit-summary-card">
          <span className="audit-summary-icon latest"><FileCheck2 size={20} /></span>
          <small>Latest sequence</small>
          <strong>{latest?.sequenceNumber ?? '—'}</strong>
          <span>Most recent recorded checkpoint</span>
        </div>

        <div className="audit-summary-card">
          <span className="audit-summary-icon valid"><ShieldCheck size={20} /></span>
          <small>Verified VALID</small>
          <strong>{validCount}</strong>
          <span>Signatures and chains verified</span>
        </div>

        <div className="audit-summary-card">
          <span className="audit-summary-icon invalid"><AlertTriangle size={20} /></span>
          <small>Other statuses</small>
          <strong>{invalidCount}</strong>
          <span>Records requiring investigation</span>
        </div>

        <div className="audit-summary-card">
          <span className="audit-summary-icon total"><Database size={20} /></span>
          <small>History available</small>
          <strong>{history.length}</strong>
          <span>Returned checkpoint records</span>
        </div>
      </section>

      {latest && (
        <section className="audit-latest-panel">
          <div className="audit-latest-icon">
            <FileCheck2 size={25} />
          </div>

          <div className="audit-latest-content">
            <span>LATEST CHECKPOINT</span>
            <h2>Sequence {latest.sequenceNumber}</h2>
            <p>{latest.checkpointID ?? 'Checkpoint ID unavailable'}</p>
          </div>

          <div className="audit-latest-status">
            <span className={latest.chainStatus === 'VALID' ? 'audit-valid-pill' : 'audit-invalid-pill'}>
              {latest.chainStatus ?? 'UNKNOWN'}
            </span>
            <small>Verification status</small>
          </div>
        </section>
      )}

      <section className="panel audit-history-panel">
        <div className="panel-heading">
          <div>
            <h3>Checkpoint history</h3>
            <p>Historical signed checkpoint metadata</p>
          </div>
          <span className="count-pill">{filteredHistory.length} RECORDS</span>
        </div>

        <div className="audit-filter-group">
          <button
            type="button"
            className={`audit-filter-button ${filter === 'ALL' ? 'selected' : ''}`}
            onClick={() => setFilter('ALL')}
          >
            All records ({history.length})
          </button>

          <button
            type="button"
            className={`audit-filter-button ${filter === 'VALID' ? 'selected' : ''}`}
            onClick={() => setFilter('VALID')}
          >
            Valid ({validCount})
          </button>

          <button
            type="button"
            className={`audit-filter-button ${filter === 'OTHER' ? 'selected' : ''}`}
            onClick={() => setFilter('OTHER')}
          >
            Other ({invalidCount})
          </button>
        </div>

        <div className="audit-history-list">
          {filteredHistory.map(item => {
            const valid = item.chainStatus === 'VALID'

            return (
              <article className="audit-history-card" key={item.checkpointID ?? item.filename}>
                <div className={`audit-history-icon ${valid ? 'valid' : 'invalid'}`}>
                  {valid ? <CheckCircle2 size={19} /> : <AlertTriangle size={19} />}
                </div>

                <div className="audit-history-details">
                  <div className="audit-history-title">
                    <h4>Checkpoint sequence {item.sequenceNumber ?? '—'}</h4>
                    <span className={valid ? 'audit-valid-pill' : 'audit-invalid-pill'}>
                      {item.chainStatus ?? 'UNKNOWN'}
                    </span>
                  </div>

                  <p className="audit-checkpoint-id">
                    {item.checkpointID ?? 'Checkpoint ID unavailable'}
                  </p>

                  <div className="audit-metadata">
                    <span><Clock3 size={13} /> {formatDate(item.createdAt)}</span>
                    <span><Database size={13} /> {item.eventCount ?? 0} audit events</span>
                    <span><ShieldCheck size={13} /> {item.algorithm ?? 'Algorithm unavailable'}</span>
                  </div>

                  {item.events?.length > 0 && (
                    <div className="audit-event-list">
                      {item.events.map(event => (
                        <div className="audit-event-summary" key={event.eventID}>
                          <strong>{event.eventType.replaceAll('_', ' ')}</strong>
                          <span>{event.status} · Request {event.requestID}</span>
                          <span>Transaction hash: {event.transactionHash}</span>
                          <span>{formatDate(event.occurredAt)}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <small className="audit-filename">{item.filename}</small>
                </div>
              </article>
            )
          })}

          {filteredHistory.length === 0 && (
            <div className="key-empty">No checkpoint records in this category.</div>
          )}
        </div>
      </section>

      <div className="audit-information-note">
        <ShieldCheck size={18} />
        <div>
          <strong>Checkpoint verification information</strong>
          <p>
            Simulator and receipt events are stored as signed checkpoints.
            The configured RSA signature and sequence/hash chain are verified
            when this history is loaded; receipt tokens and purchase payloads
            are not stored.
          </p>
        </div>
      </div>
    </div>
  )
}


function BackupRecoveryPage({
  backupData,
  usbDevice,
  authCredentials,
  isAdministrator,
  onRefresh,
  refreshing,
}) {
  const [filter, setFilter] = useState('ALL')
  const [backupRunning, setBackupRunning] = useState(false)
  const [backupMessage, setBackupMessage] = useState('')
  const [backupError, setBackupError] = useState('')
  const [companionDevice, setCompanionDevice] = useState(null)
  const [companionBackupStatus, setCompanionBackupStatus] = useState(null)
  const [selectedUsbDrive, setSelectedUsbDrive] = useState('')
  const [backupPreviewFile, setBackupPreviewFile] = useState(null)
  const [backupPreviewPassword, setBackupPreviewPassword] = useState('')
  const [backupPreview, setBackupPreview] = useState(null)
  const [selectedPreviewEntry, setSelectedPreviewEntry] = useState('')
  const [previewRunning, setPreviewRunning] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const hostedMode = Boolean(backupData?.providerRecovery)
  const checks = backupData?.checks ?? []
  const backupAvailable = backupData?.available === true
  const backendDetectionKnown = ['CONNECTED', 'NOT_CONNECTED'].includes(
    usbDevice?.status
  )

  useEffect(() => {
    let cancelled = false
    let timer
    const refreshCompanionStatus = async () => {
      const [status, backupStatus] = await Promise.all([
        getUsbCompanionStatus(),
        getUsbCompanionBackupStatus(),
      ])
      if (cancelled) return
      setCompanionDevice(status)
      setCompanionBackupStatus(backupStatus)
      timer = window.setTimeout(refreshCompanionStatus, 15000)
    }

    refreshCompanionStatus()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [])

  const displayedUsbDevice = backendDetectionKnown
    ? usbDevice
    : companionDevice ?? usbDevice
  const connectedUsbDrives = companionDevice?.status === 'CONNECTED'
    ? companionDevice.devices
    : []
  const hasHostedBackupReport =
    ['PASS', 'PARTIAL', 'FAIL'].includes(companionBackupStatus?.overallStatus) &&
    Boolean(companionBackupStatus.localArchive && companionBackupStatus.usbArchive)
  const hostedBackupCanRun = canCreateHostedBackup({
    companionReachable: companionBackupStatus !== null,
    usbStatus: companionDevice?.status,
    usbDevices: connectedUsbDrives,
    selectedUsbDrive,
  })

  const backupChecks = hostedMode
    ? [
        ...checks,
        ...(hasHostedBackupReport
          ? [
              {
                name: 'LOCAL_ENCRYPTED_ARCHIVE',
                ...companionBackupStatus.localArchive,
              },
              {
                name: 'USB_BACKUP',
                ...companionBackupStatus.usbArchive,
              },
            ]
          : []),
      ]
    : checks

  const snapshotChecks = backupChecks.filter(
    check => check.name.startsWith('BACKUP_')
  )

  const archiveCheck = hostedMode
    ? hasHostedBackupReport ? companionBackupStatus.localArchive : undefined
    : backupChecks.find(check => check.name === 'LOCAL_ENCRYPTED_ARCHIVE')

  const usbCheck = hostedMode
    ? hasHostedBackupReport ? companionBackupStatus.usbArchive : undefined
    : backupChecks.find(check => check.name === 'USB_BACKUP')

  const taskCheck = backupChecks.find(
    check => check.name === 'SCHEDULED_TASK'
  )

  const passed = backupChecks.filter(check => check.status === 'PASS').length
  const failed = backupChecks.filter(check => check.status === 'FAIL').length

  const filteredChecks = backupChecks.filter(check =>
    filter === 'ALL' || check.status === filter
  )
  const selectedPreview =
    backupPreview?.entries.find(entry => entry.name === selectedPreviewEntry) ??
    backupPreview?.entries[0]
  const formatBackupSize = bytes => {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  const inspectBackup = async () => {
    setPreviewRunning(true)
    setPreviewError('')
    setBackupPreview(null)
    try {
      if (companionBackupStatus === null) {
        throw new Error('The local companion is not reachable; backup previews are processed on this computer.')
      }
      const result = await inspectEncryptedBackupWithCompanion({
        file: backupPreviewFile,
        password: backupPreviewPassword,
      })
      setBackupPreview(result)
      setSelectedPreviewEntry(result.entries[0]?.name ?? '')
    } catch (error) {
      setPreviewError(error.message)
    } finally {
      setBackupPreviewPassword('')
      setPreviewRunning(false)
    }
  }

  const createBackup = async () => {
    setBackupRunning(true)
    setBackupMessage('')
    setBackupError('')
    try {
      if (hostedMode) {
      if (companionBackupStatus === null) {
        throw new Error('The local companion is not reachable; backup files cannot be saved on this computer.')
        }
      const selectedDrive = connectedUsbDrives.some(device => device.drive === selectedUsbDrive)
          ? selectedUsbDrive
        : connectedUsbDrives.length === 1
          ? connectedUsbDrives[0].drive
            : ''
      if (connectedUsbDrives.length > 1 && !selectedDrive) {
        throw new Error('Select which connected USB drive should receive the backup.')
        }
        const exportResponse = await fetch('/odata/v4/control-tower/createHostedBackupExport', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...await getRequestAuthHeaders(authCredentials, 'POST'),
          },
          body: JSON.stringify({}),
        })
        const exportPayload = await exportResponse.json()
        if (!exportResponse.ok) {
          throw new Error(exportPayload.error?.message || `Hosted export failed with HTTP ${exportResponse.status}`)
        }
        const exportResult = exportPayload.value ?? exportPayload
        const localResult = await sendHostedBackupToCompanion({
          archiveBase64: exportResult.archiveBase64,
          filename: exportResult.filename,
          sha256: exportResult.sha256,
          usbDrive: selectedDrive || undefined,
        })
        setCompanionBackupStatus(localResult)
        setBackupMessage(
          `${localResult.overallStatus} (${localResult.filename}): Downloads copy ${
            localResult.localArchive.status === 'PASS'
              ? `verified at ${localResult.localArchive.path}`
              : localResult.localArchive.detail
          }; USB copy ${
            localResult.usbArchive.status === 'PASS'
              ? `verified at ${localResult.usbArchive.path}`
              : localResult.usbArchive.detail
          }`
        )
        if (localResult.statusReportError) {
          setBackupError(localResult.statusReportError)
        }
        return
      }

      const response = await fetch('/odata/v4/control-tower/createVerifiedBackups', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...await getRequestAuthHeaders(authCredentials, 'POST'),
        },
        body: JSON.stringify({}),
      })
      const payload = await response.json()
      if (!response.ok) {
        throw new Error(payload.error?.message || `Backup run failed with HTTP ${response.status}`)
      }

      const result = payload.value ?? payload
      const resultChecks = typeof result.checks === 'string'
        ? JSON.parse(result.checks)
        : result.checks ?? []
      const usbCheck = resultChecks.find(check => check.name === 'USB_BACKUP')
      setBackupMessage(
        `${result.overallStatus}: local archive ${
          result.localArchive ? 'saved' : 'failed'
        }; USB archive ${
          result.usbArchive ? 'saved' : usbCheck?.detail ?? 'not created'
        }`
      )
      await onRefresh()
    } catch (error) {
      setBackupError(error.message)
    } finally {
      setBackupRunning(false)
    }
  }

  const getLabel = name => {
    if (name.startsWith('BACKUP_')) {
      return name.replace('BACKUP_', '').replaceAll('_', ' ')
    }

    return {
      LOCAL_ENCRYPTED_ARCHIVE: 'Local encrypted archive',
      USB_BACKUP: 'External USB backup',
      SCHEDULED_TASK: 'Scheduled checkpoint task',
      NEON_POINT_IN_TIME_RECOVERY: 'Neon point-in-time recovery',
    }[name] ?? name
  }

  return (
    <div className="backup-page">
      <section className="page-heading">
        <div>
          <div className="eyebrow">CONTROLTOWER AI / RESILIENCE</div>
          <h1>Backup & Recovery</h1>
          <p>Run and verify encrypted manual backups of application and audit data.</p>
        </div>
        <div className="operation-actions">
          <button
            className="refresh-button"
            onClick={onRefresh}
            disabled={refreshing || backupRunning}
          >
            <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
            {refreshing ? 'Refreshing...' : 'Refresh backup status'}
          </button>
          {isAdministrator && (
            <button
              type="button"
              disabled={
                backupRunning ||
                !backupData?.configured ||
                (hostedMode && !hostedBackupCanRun)
              }
              onClick={createBackup}
            >
              <Database size={16} />
              {backupRunning ? 'Creating and verifying...' : 'Create and verify backups'}
            </button>
          )}
        </div>
      </section>
      {backupData?.configurationReason && !backupData.configured && (
        <p className="operation-error" role="status">{backupData.configurationReason}</p>
      )}
      {backupData?.providerRecovery && (
        <section className={`provider-recovery-card ${backupData.providerRecovery.available ? 'available' : ''}`}>
          <Database size={19} />
          <div>
            <strong>Neon point-in-time recovery: {backupData.providerRecovery.status}</strong>
            <p>{backupData.providerRecovery.detail}</p>
            {backupData.providerRecovery.historyRetentionLabel && (
              <small>
                History window: {backupData.providerRecovery.historyRetentionLabel}
              </small>
            )}
          </div>
        </section>
      )}
      {backupMessage && <p role="status" aria-live="polite">{backupMessage}</p>}
      {backupError && <p className="operation-error" role="alert">{backupError}</p>}

      <section className="backup-summary-grid">
        <div className="backup-summary-card">
          <span className="backup-summary-icon"><Database size={20} /></span>
          <small>Recovery snapshots</small>
          <strong>{snapshotChecks.length}</strong>
          <span>Database snapshot checks</span>
        </div>

        <div className="backup-summary-card">
          <span className="backup-summary-icon"><CheckCircle2 size={20} /></span>
          <small>Checks passed</small>
          <strong>{passed}</strong>
          <span>Successful backup checks</span>
        </div>

        <div className="backup-summary-card">
          <span className="backup-summary-icon warning"><AlertTriangle size={20} /></span>
          <small>Checks failed</small>
          <strong>{failed}</strong>
          <span>Require investigation</span>
        </div>

        <div className="backup-summary-card">
          <span className="backup-summary-icon"><ShieldCheck size={20} /></span>
          <small>Total backup checks</small>
          <strong>{backupChecks.length}</strong>
          <span>Reported by security monitor</span>
        </div>
      </section>

      <section className="backup-status-grid">
        <article className="panel backup-status-card">
          <div className="panel-heading">
            <div>
              <h3>Local encrypted archive</h3>
              <p>Recovery archive availability</p>
            </div>
            <LockKeyhole size={20} />
          </div>
          <BackupStatus
            check={archiveCheck}
            missingMessage={hostedMode
              ? 'No hosted archive has been copied to this Windows user’s Downloads folder yet.'
              : 'No verified local archive yet. Configure backend backup settings, then run a backup.'}
          />
        </article>

        <article className="panel backup-status-card">
          <div className="panel-heading">
            <div>
              <h3>{displayedUsbDevice?.status === 'UNVERIFIED' ? 'USB device status' : 'External USB drive'}</h3>
              <p>
                {displayedUsbDevice?.detectionSource === 'LOCAL_COMPANION'
                  ? 'Read-only detection on this PC via the local companion'
                  : displayedUsbDevice?.detectionSource === 'WINDOWS_HOST'
                  ? 'Live removable-drive detection reported by the Windows host'
                  : displayedUsbDevice?.status === 'UNVERIFIED'
                  ? 'Physical USB connection and ejection cannot be checked in Docker'
                  : 'Live removable-drive detection on the backend host'}
              </p>
            </div>
            <Usb size={20} />
          </div>
          <UsbDeviceStatus device={displayedUsbDevice} />
          {hostedMode && companionDevice?.status === 'CONNECTED' && companionDevice.devices.length > 1 && (
            <label className="usb-drive-select">
              USB destination
              <select
                value={selectedUsbDrive}
                onChange={event => setSelectedUsbDrive(event.target.value)}
              >
                <option value="">Select a connected drive</option>
                {companionDevice.devices.map(device => (
                  <option value={device.drive} key={device.drive}>
                    {device.drive} ({device.freeBytes === null
                      ? 'free space unknown'
                      : `${(device.freeBytes / (1024 ** 3)).toFixed(1)} GB free`})
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="usb-backup-verification">
            <strong>USB backup verification</strong>
            <BackupStatus
              check={usbCheck}
              missingMessage="Drive detection is not backup verification. Configure the E: destination and run a backup."
            />
          </div>
        </article>

        <article className="panel backup-status-card">
          <div className="panel-heading">
            <div>
              <h3>Scheduled checkpoint task</h3>
              <p>Windows Task Scheduler status</p>
            </div>
            <Clock3 size={20} />
          </div>
          <BackupStatus
            check={taskCheck}
            missingMessage="Manual-only mode is selected; no scheduled task was created."
          />
        </article>
      </section>

      <section className="panel backup-inventory-panel">
        <div className="panel-heading">
          <div>
            <h3>Backup verification inventory</h3>
            <p>Results from the latest encrypted backup run</p>
          </div>
          <span className="count-pill">{filteredChecks.length} RESULTS</span>
        </div>

        <div className="backup-filter-group">
          {[
            { label: 'All checks', value: 'ALL' },
            { label: 'Passed', value: 'PASS' },
            { label: 'Failed', value: 'FAIL' },
          ].map(item => (
            <button
              type="button"
              key={item.value}
              className={`backup-filter-button ${filter === item.value ? 'selected' : ''}`}
              onClick={() => setFilter(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="backup-check-list">
          {filteredChecks.map(check => {
            const success = check.status === 'PASS'
            const skipped = check.status === 'SKIPPED'
            const statusClass = success ? 'success' : skipped ? 'skipped' : 'failure'

            return (
              <article className="backup-check-row" key={check.name}>
                <div className={`backup-check-icon ${statusClass}`}>
                  {success
                    ? <CheckCircle2 size={19} />
                    : skipped
                    ? <Clock3 size={19} />
                    : <AlertTriangle size={19} />}
                </div>

                <div className="backup-check-content">
                  <strong>{getLabel(check.name)}</strong>
                  <span>{check.detail}</span>
                </div>

                <span className={`backup-check-status ${statusClass}`}>
                  {check.status}
                </span>
              </article>
            )
          })}

          {filteredChecks.length === 0 && (
            <div className="key-empty">
              {backupAvailable
                ? 'No backup checks found in this category.'
                : 'No backup run has been recorded yet.'}
            </div>
          )}
        </div>

        <div className="backup-report-footer">
          <span>
            <Clock3 size={14} /> Latest backup: {formatDate(
              hostedMode
                ? companionBackupStatus?.generatedAt
                : backupData?.generatedAt
            )}
          </span>
          <span>{passed} passed / {failed} failed</span>
        </div>
      </section>

      {isAdministrator && (
        <section className="panel backup-preview-panel">
          <div className="panel-heading">
            <div>
              <h3>View an encrypted backup</h3>
              <p>Preview archive contents locally without extracting the full backup.</p>
            </div>
            <LockKeyhole size={20} />
          </div>
          <p className="backup-preview-privacy">
            The selected file and password are sent only to the local Windows
            companion, not to the CAP service. Preview supports archives up to
            50 MB and displays limited text snippets. Extract hosted ZIP backups
            with 7-Zip; use the recovery command for legacy CTBAK files.
          </p>
          <div className="backup-preview-controls">
            <label>
              Encrypted backup (.zip or legacy .ctbak)
              <input
                type="file"
                accept=".zip,.ctbak"
                disabled={previewRunning}
                onChange={event => {
                  setBackupPreviewFile(event.target.files?.[0] ?? null)
                  setBackupPreview(null)
                  setPreviewError('')
                }}
              />
            </label>
            <label>
              Backup password
              <input
                type="password"
                autoComplete="new-password"
                value={backupPreviewPassword}
                disabled={previewRunning}
                onChange={event => setBackupPreviewPassword(event.target.value)}
              />
            </label>
            <button
              type="button"
              disabled={
                previewRunning ||
                !backupPreviewFile ||
                !backupPreviewPassword ||
                companionBackupStatus === null
              }
              onClick={inspectBackup}
            >
              {previewRunning ? 'Decrypting locally...' : 'Preview backup'}
            </button>
          </div>
          {previewError && <p className="operation-error" role="alert">{previewError}</p>}
          {backupPreview && (
            <div className="backup-preview-results">
              <p>
                <strong>{backupPreview.filename}</strong>
                {' · '}{backupPreview.entries.length} entries
                {backupPreview.generatedAt && ` · Created ${formatDate(backupPreview.generatedAt)}`}
              </p>
              <div className="backup-preview-browser">
                <div className="backup-preview-entry-list" aria-label="Backup entries">
                  {backupPreview.entries.map(entry => (
                    <button
                      type="button"
                      key={entry.name}
                      className={entry.name === selectedPreview?.name ? 'selected' : ''}
                      aria-pressed={entry.name === selectedPreview?.name}
                      onClick={() => setSelectedPreviewEntry(entry.name)}
                    >
                      <span>{entry.name}</span>
                      <small>{entry.kind} · {formatBackupSize(entry.sizeBytes)}</small>
                    </button>
                  ))}
                </div>
                {selectedPreview && (
                  <article className="backup-preview-content">
                    <h4>{selectedPreview.name}</h4>
                    {selectedPreview.kind === 'TEXT' ? (
                      <>
                        <pre>{selectedPreview.preview || '(Empty file)'}</pre>
                        {selectedPreview.previewTruncated && (
                          <small>Preview is truncated. Extract the archive to view the full file.</small>
                        )}
                      </>
                    ) : (
                      <p>
                        {selectedPreview.kind === 'SQLITE'
                          ? 'SQLite database snapshot. Extract the archive to inspect its tables.'
                          : 'Binary entry. Extract the archive to inspect this file.'}
                      </p>
                    )}
                  </article>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      <div className="backup-information-note">
        <ShieldCheck size={19} />
        <div>
          <strong>Recovery verification boundary</strong>
          <p>
            {hostedMode
              ? 'Hosted exports contain a consistent PostgreSQL application and audit snapshot encrypted with scrypt-derived AES-256-GCM. The Windows companion verifies the archive SHA-256 after writing it to this user’s Downloads folder and the selected USB drive. Neon point-in-time recovery remains the database restore mechanism; the exported archive is an encrypted snapshot, not an automatic restore package.'
              : 'Each archive is password-protected using scrypt-derived AES-256-GCM encryption and verified by decrypting it in memory and checking every entry hash. Use the recovery command with the same password to extract verified files. Retention removes only ControlTower-generated archives older than the configured period. Backups are manual only; no scheduled task is created.'}
          </p>
        </div>
      </div>
    </div>
  )
}

function UsbDeviceStatus({ device }) {
  const status = device?.status ?? 'UNAVAILABLE'
  const unverified = status === 'UNVERIFIED'
  const connected = status === 'CONNECTED'
  const notConnected = status === 'NOT_CONNECTED'
  const style = connected ? 'healthy' : notConnected ? 'unhealthy' : 'unavailable'
  const formatCapacity = value => {
    if (!Number.isFinite(value)) return 'unknown capacity'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    let capacity = value
    let unitIndex = 0
    while (capacity >= 1024 && unitIndex < units.length - 1) {
      capacity /= 1024
      unitIndex += 1
    }
    return `${capacity.toFixed(1)} ${units[unitIndex]}`
  }
  const detail = unverified
    ? device.detail
    : connected
    ? device.devices.map(item => {
        const capacity = Number.isFinite(item.sizeBytes)
          ? `${formatCapacity(item.freeBytes)} free of ${formatCapacity(item.sizeBytes)}`
          : 'capacity unknown'
        return `${item.drive} · ${capacity}`
      }).join(', ')
    : device?.detail ?? 'The backend did not return a live USB status.'

  return (
    <div className={`backup-status-result ${style}`}>
      {connected
        ? <CheckCircle2 size={19} />
        : <AlertTriangle size={19} />}
      <div>
        <strong>
          {unverified
            ? 'Physical USB status unverified'
            : connected
              ? 'Device detected'
              : notConnected
                ? 'No removable drive detected'
                : 'Detection unavailable'}
        </strong>
        <span>{detail}</span>
        {device?.checkedAt && (
          <span>Checked {formatDate(device.checkedAt)}</span>
        )}
      </div>
    </div>
  )
}


function BackupStatus({ check, missingMessage }) {
  if (!check) {
    return (
      <div className="backup-status-result unavailable">
        <AlertTriangle size={19} />
        <div>
          <strong>Not run</strong>
          <span>{missingMessage}</span>
        </div>
      </div>
    )
  }

  if (['NOT_CONFIGURED', 'NOT_RUN', 'READY'].includes(check.status)) {
    return (
      <div className="backup-status-result unavailable">
        <Clock3 size={19} />
        <div>
          <strong>{check.status === 'READY' ? 'Ready' : check.status === 'NOT_RUN' ? 'Not run' : 'Not configured'}</strong>
          <span>{check.detail}</span>
        </div>
      </div>
    )
  }

  if (check.status === 'SKIPPED') {
    return (
      <div className="backup-status-result skipped">
        <Clock3 size={19} />
        <div>
          <strong>Skipped</strong>
          <span>{check.detail}</span>
        </div>
      </div>
    )
  }

  const success = check.status === 'PASS'

  return (
    <div className={`backup-status-result ${success ? 'healthy' : 'unhealthy'}`}>
      {success
        ? <CheckCircle2 size={19} />
        : <AlertTriangle size={19} />}
      <div>
        <strong>{check.status}</strong>
        <span>{check.detail}</span>
      </div>
    </div>
  )
}


function AlertHistoryPage({ alertData, onRefresh, refreshing }) {
  const [filter, setFilter] = useState('ALL')
  const [search, setSearch] = useState('')

  const history = alertData?.history ?? []
  const state = alertData?.state

  const alertCount = history.filter(event => event.status === 'ALERT').length
  const recoveryCount = history.filter(event => event.status === 'HEALTHY').length

  const filteredEvents = history
    .filter(event => {
      const matchesFilter =
        filter === 'ALL' ||
        (filter === 'ALERT' && event.status === 'ALERT') ||
        (filter === 'HEALTHY' && event.status === 'HEALTHY')

      const term = search.trim().toLowerCase()
      const matchesSearch =
        !term ||
        event.eventType.toLowerCase().includes(term) ||
        event.status.toLowerCase().includes(term) ||
        event.failedChecks.join(' ').toLowerCase().includes(term) ||
        (event.monitorReport ?? '').toLowerCase().includes(term)

      return matchesFilter && matchesSearch
    })
    .slice()
    .sort((a, b) => new Date(b.eventTime) - new Date(a.eventTime))

  return (
    <div className="alert-history-page">
      <section className="page-heading">
        <div>
          <div className="eyebrow">CONTROLTOWER AI / INCIDENT MONITORING</div>
          <h1>Alert History</h1>
          <p>Review recorded security alerts, recovery events and monitoring transitions.</p>
        </div>

        <button
          className="refresh-button"
          onClick={onRefresh}
          disabled={refreshing}
        >
          <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
          {refreshing ? 'Refreshing...' : 'Refresh history'}
        </button>
      </section>

      <section className="alert-current-state">
        <div className={`alert-current-icon ${state?.status === 'HEALTHY' ? 'healthy' : 'warning'}`}>
          {state?.status === 'HEALTHY'
            ? <CheckCircle2 size={24} />
            : <AlertTriangle size={24} />}
        </div>

        <div className="alert-current-copy">
          <span>CURRENT MONITORING STATE</span>
          <h2>{state?.status ?? 'UNKNOWN'}</h2>
          <p>
            {state?.failedChecks?.length
              ? `Failed checks: ${state.failedChecks.join(', ')}`
              : 'No failed checks reported in the latest alert state.'}
          </p>
        </div>

        <div className="alert-current-time">
          <small>Last state update</small>
          <strong>{formatDate(state?.updatedAt)}</strong>
        </div>
      </section>

      <section className="alert-summary-grid">
        <div className="alert-summary-card">
          <span className="alert-summary-icon total"><Bell size={20} /></span>
          <small>Total recorded events</small>
          <strong>{history.length}</strong>
          <span>Events returned by CAP</span>
        </div>

        <div className="alert-summary-card">
          <span className="alert-summary-icon warning"><AlertTriangle size={20} /></span>
          <small>Security alerts</small>
          <strong>{alertCount}</strong>
          <span>Recorded ALERT events</span>
        </div>

        <div className="alert-summary-card">
          <span className="alert-summary-icon recovery"><CheckCircle2 size={20} /></span>
          <small>Recovery events</small>
          <strong>{recoveryCount}</strong>
          <span>Recorded HEALTHY events</span>
        </div>
      </section>

      <section className="panel alert-events-panel">
        <div className="panel-heading">
          <div>
            <h3>Security event timeline</h3>
            <p>Actual alert transition records from the backend</p>
          </div>
          <span className="count-pill">{filteredEvents.length} EVENTS</span>
        </div>

        <div className="alert-toolbar">
          <div className="alert-search">
            <Search size={17} />
            <input
              type="search"
              placeholder="Search event, failed check or report..."
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
          </div>

          <div className="alert-filter-group">
            {[
              { label: 'All', value: 'ALL' },
              { label: 'Alerts', value: 'ALERT' },
              { label: 'Recoveries', value: 'HEALTHY' },
            ].map(item => (
              <button
                type="button"
                key={item.value}
                className={`alert-filter-button ${filter === item.value ? 'selected' : ''}`}
                onClick={() => setFilter(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="alert-event-list">
          {filteredEvents.map((event, index) => {
            const recovered = event.status === 'HEALTHY'

            return (
              <article
                className={`alert-event-card ${recovered ? 'recovered' : 'incident'}`}
                key={`${event.eventTime}-${event.eventType}-${index}`}
              >
                <div className={`alert-event-icon ${recovered ? 'recovered' : 'incident'}`}>
                  {recovered
                    ? <CheckCircle2 size={20} />
                    : <AlertTriangle size={20} />}
                </div>

                <div className="alert-event-content">
                  <div className="alert-event-heading">
                    <h4>{event.eventType.replaceAll('_', ' ')}</h4>
                    <span className={`alert-event-status ${recovered ? 'recovered' : 'incident'}`}>
                      {event.status}
                    </span>
                  </div>

                  <p>
                    {event.failedChecks.length
                      ? `Failed checks: ${event.failedChecks.join(', ')}`
                      : 'No failed checks recorded for this event.'}
                  </p>

                  <div className="alert-event-metadata">
                    <span><Clock3 size={13} /> {formatDate(event.eventTime)}</span>
                    <span><FileCheck2 size={13} /> {event.monitorReport ?? 'Report unavailable'}</span>
                  </div>
                </div>
              </article>
            )
          })}

          {filteredEvents.length === 0 && (
            <div className="alert-empty">
              <Bell size={25} />
              <strong>No matching events found</strong>
              <span>Try another filter or search term.</span>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setFilter('ALL')
                  setSearch('')
                }}
              >
                Clear filters
              </button>
            </div>
          )}
        </div>

        <div className="alert-history-footer">
          <span><Clock3 size={14} /> Latest state: {formatDate(state?.updatedAt)}</span>
          <span>Showing {filteredEvents.length} of {history.length} events</span>
        </div>
      </section>

      <div className="alert-information-note">
        <ShieldCheck size={18} />
        <div>
          <strong>Alert history integrity</strong>
          <p>
            Events are displayed from the persistent alert-history records
            returned by the CAP dashboard service. This page does not create,
            modify or simulate security incidents.
          </p>
        </div>
      </div>
    </div>
  )
}


export default App
