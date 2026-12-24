import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import DeploymentRoot from './deployment-root.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <DeploymentRoot />
  </StrictMode>,
)
