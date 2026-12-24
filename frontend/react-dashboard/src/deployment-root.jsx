import { Auth0Provider, useAuth0 } from '@auth0/auth0-react'
import App from './App.jsx'

const isLocalDevelopment =
  import.meta.env.DEV || import.meta.env.VITE_APP_MODE === 'local'
const auth0Config = {
  domain: import.meta.env.VITE_AUTH0_DOMAIN,
  clientId: import.meta.env.VITE_AUTH0_CLIENT_ID,
  audience: import.meta.env.VITE_AUTH0_AUDIENCE,
}

export function AuthenticatedApp() {
  const auth0 = useAuth0()
  return <App auth0={auth0} />
}

export function Auth0ConfigurationError() {
  return (
    <main className="loading-screen" role="alert">
      <h2>CONTROLTOWER AI sign-in is not configured</h2>
      <p>Set the Auth0 domain, client ID, and API audience in the frontend deployment environment.</p>
    </main>
  )
}

export default function DeploymentRoot() {
  if (isLocalDevelopment) return <App />

  if (!auth0Config.domain || !auth0Config.clientId || !auth0Config.audience) {
    return <Auth0ConfigurationError />
  }

  return (
    <Auth0Provider
      domain={auth0Config.domain}
      clientId={auth0Config.clientId}
      authorizationParams={{
        redirect_uri: window.location.origin,
        audience: auth0Config.audience,
        scope: 'openid profile email',
      }}
    >
      <AuthenticatedApp />
    </Auth0Provider>
  )
}
