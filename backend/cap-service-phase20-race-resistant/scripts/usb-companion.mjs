import { createUsbCompanionServer, parseUsbCompanionAllowedOrigins } from '../srv/lib/usb-companion-server.js'

const port = 4317
const originArgumentIndex = process.argv.indexOf('--origin')
const originArgument = originArgumentIndex >= 0
  ? process.argv[originArgumentIndex + 1]
  : undefined

try {
  const allowedOrigins = parseUsbCompanionAllowedOrigins(
    originArgument ?? process.env.CONTROLTOWER_USB_COMPANION_ALLOWED_ORIGINS
  )
  const server = createUsbCompanionServer({ allowedOrigins })

  server.on('error', error => {
    console.error(`[CONTROLTOWER USB COMPANION] Could not start: ${error.message}`)
    process.exitCode = 1
  })
  server.listen(port, '127.0.0.1', () => {
    console.log(
      `[CONTROLTOWER USB COMPANION] Listening on http://127.0.0.1:${port}; allowed dashboard origins: ${[...allowedOrigins].join(', ')}`
    )
  })

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => server.close())
  }
} catch (error) {
  console.error(`[CONTROLTOWER USB COMPANION] ${error.message}`)
  process.exitCode = 1
}
