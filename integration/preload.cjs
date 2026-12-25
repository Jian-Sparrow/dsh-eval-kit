const { contextBridge } = require('electron')
const base = process.argv.find(arg => arg.startsWith('--eval-stream-base=')).split('=')[1]
contextBridge.exposeInMainWorld('__DSH_TRANSPORT__', { streamBaseUrl: base })
