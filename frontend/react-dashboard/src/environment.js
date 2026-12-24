export function isLocalDevelopmentMode({ dev, appMode }) {
  return dev || appMode === 'local'
}
