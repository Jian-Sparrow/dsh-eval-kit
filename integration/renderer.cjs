// Minimal Electron carrier for the real DSH frontend, without production accounts or a packaged Host.
const { app, BrowserWindow, protocol, session } = require('electron')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

app.setPath('userData', process.env.TMPDIR)
app.disableHardwareAcceleration()
app.dock?.hide()
protocol.registerSchemesAsPrivileged([{
  scheme: 'dsh-app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
}])
let win
app.whenReady().then(async () => {
  const url = new URL(process.env.EVAL_LOOPBACK)
  if (url.hostname !== '127.0.0.1' || process.env.DSH_SNAPSHOT !== 'replay') throw Error('Expected the isolated replay server')
  const { forwardWebRequest } = await import(pathToFileURL(join(process.env.TMPDIR, 'web-document.mjs')))
  const login = await fetch(url, { redirect: 'manual' })
  const cookie = login.headers.getSetCookie()[0]?.split(';')[0]
  if (login.status !== 303 || !cookie) throw Error('Test login failed')
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }))
  // Mirror the Desktop carrier for the replay Host's live Session stream.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['ws://*/*', 'wss://*/*'] }, (details, done) => {
    const target = new URL(details.url)
    const headers = new Headers(details.requestHeaders)
    if (details.webContentsId !== win?.webContents.id || headers.get('origin') !== 'dsh-app://app' ||
        target.protocol !== 'ws:' || target.host !== url.host) return done({ cancel: true })
    headers.set('origin', url.origin)
    headers.set('cookie', cookie)
    headers.set('sec-fetch-site', 'same-origin')
    done({ requestHeaders: Object.fromEntries(headers) })
  })
  protocol.handle('dsh-app', request => new URL(request.url).host === 'app'
    ? forwardWebRequest(request, url.origin, cookie)
    : new Response(null, { status: 403 }))
  win = new BrowserWindow({
    show: false, width: 1400, height: 900,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      preload: join(__dirname, 'preload.cjs'), additionalArguments: ['--eval-stream-base=' + url.origin],
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  await win.loadURL('dsh-app://app/')
}).catch(e => { console.error(e.message); app.exit(1) })
