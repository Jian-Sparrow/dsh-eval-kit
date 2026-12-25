import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { validateRun } from '../src/evaluate.js'

async function main() {
  const [file, label, baselineId] = process.argv.slice(2)
  if (!file || !label) throw Error('用法：node bin/eval.js <suite.json> <版本标记> [基线 ID]')
  const suite = JSON.parse(await readFile(file, 'utf8'))
  validateRun({ suite, mode: 'agent', label, baselineId })
  // Use the test server's one launch URL. Keep credentials in this process.
  const url = URL.parse(process.env.DSH_EVAL_WEB_URL)
  if (!url || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      !['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.searchParams.has('token')) {
    throw Error('请用 DSH_EVAL_WEB_URL 指定本机隔离 DSH Web 输出的完整启动地址')
  }
  const login = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) })
  const cookie = login.headers.getSetCookie()[0]?.split(';')[0]
  if (login.status !== 303 || !cookie) throw Error('DSH 测试实例登录失败')
  url.search = ''
  async function request(path, data) {
    const res = await fetch(new URL('api/eval/' + path, url), {
      method: data ? 'POST' : 'GET', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(data), redirect: 'error', signal: AbortSignal.timeout(30000)
    })
    if (!res.headers.get('content-type')?.includes('application/json')) throw Error('评测接口 HTTP ' + res.status)
    const result = await res.json()
    if (!res.ok) throw Error(result.error || '评测接口 HTTP ' + res.status)
    return result
  }
  const { id } = await request('run', { suite, mode: 'agent', label, baselineId })
  console.error('运行 ID ' + id)
  let stopping = false
  const cancel = () => { stopping = true }
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try {
    while (true) {
      const { active } = await request('status?brief')
      if (active?.id !== id) break
      if (stopping) {
        await request('cancel', { id })
        stopping = false
      }
      await sleep(1000)
    }
    const report = await request('report?id=' + id)
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = ({ pass: 0, fail: 1, error: 2 })[report.gate] ?? 2
  } finally {
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
}

main().catch(e => {
  console.error(e.message)
  process.exitCode = 2
})
