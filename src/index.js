import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { compare, grade, suiteHash, summarize, validateRun } from './evaluate.js'
import { runSession } from './session.js'
import { connectDesktop } from './desktop.js'
import { assessRubric } from './judge.js'

export const name = 'eval-kit'
export const inject = ['connection', 'sessionController', 'workspaceRegistry', 'llm']
const sample = JSON.parse(readFileSync(new URL('../examples/smoke.json', import.meta.url), 'utf8'))
const response = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } })
const errorText = e => String(e?.message ?? e).slice(0, 800)
const reportId = /^\d{13}-[0-9a-f-]{36}$/

function brief({ id, label, mode, suite, started, status, planned, summary }) {
  return { id, label, mode, name: suite.name, started, status, planned, summary }
}

async function execute(ctx, report, baseline, active, connection, signal) {
  let desktop
  try {
    if (report.mode === 'desktop') desktop = await connectDesktop({ ...connection, signal })
    const { suite } = report
    for (let trial = 1; trial <= suite.trials; trial++) {
      for (const item of suite.cases) {
        signal.throwIfAborted()
        active.current = { id: item.id, trial }
        const row = { ...active.current }
        try {
          // The Host never accepts a path or a command from the suite.
          const cwd = await mkdtemp(join(tmpdir(), 'dsh-eval-case-'))
          // The renderer only enables the composer for an attached workspace.
          const target = desktop ? { workspaceId: (await ctx.workspaceRegistry.create(cwd)).id } : { cwd }
          const capture = await runSession(ctx.sessionController, { ...item, ...target, timeoutMs: suite.timeoutMs, signal, desktop })
          Object.assign(row, capture)
          Object.assign(row, grade(capture.turns, item.expect, report.mode))
          if (row.status === 'pass' && item.expect.rubric) {
            row.judgment = await assessRubric(ctx.llm, suite.judge, item, row.turns, suite.timeoutMs, signal)
            if (row.judgment.score < suite.judge.minScore) {
              row.status = 'fail'
              row.failures.push('语义评分低于 ' + suite.judge.minScore)
            }
          }
        } catch (e) {
          Object.assign(row, { status: 'error', sessionId: e.sessionId ?? row.sessionId, turns: e.turns ?? row.turns ?? [], failures: [errorText(e)] })
        }
        report.results.push(row)
        active.done++
        signal.throwIfAborted()
      }
    }
    report.status = 'completed'
  } catch (e) {
    report.status = signal.aborted ? 'cancelled' : 'error'
    report.message = signal.aborted ? '评测已停止' : errorText(e)
  } finally {
    if (desktop) {
      try { await desktop.close() }
      catch (e) { report.status = 'error'; report.message = errorText(e) }
    }
    report.finished = new Date().toISOString()
    report.summary = summarize(report.results)
    if (baseline && report.status === 'completed' && !report.summary.error) {
      report.comparison = compare(baseline, report)
    }
    report.gate = report.status !== 'completed' || report.summary.error ? 'error'
      : report.summary.fail || report.comparison?.regressions.length ? 'fail' : 'pass'
  }
}

export function apply(ctx) {
  const root = join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'eval', 'runs')
  const instanceId = randomUUID()
  const port = Number(process.env.DSH_EVAL_CDP_PORT)
  const desktopEnabled = Number.isInteger(port) && port > 0 && port <= 65535
  let active = null
  let job
  let latest
  let disposed = false

  async function read(id) {
    if (!reportId.test(id)) throw Error('报告 ID 无效')
    if (latest?.id === id) return latest
    return JSON.parse(await readFile(join(root, id + '.json'), 'utf8'))
  }

  async function recent() {
    let files
    try { files = await readdir(root) }
    catch (e) { if (e.code === 'ENOENT') return []; throw e }
    return files.filter(f => f.endsWith('.json') && reportId.test(f.slice(0, -5)))
      .sort().reverse().slice(0, 20).map(f => f.slice(0, -5))
  }

  async function start(input) {
    const { mode, label, suite, baselineId } = validateRun(input)
    if (mode === 'desktop' && !desktopEnabled) throw Error('请在隔离 Desktop 中设置 DSH_EVAL_CDP_PORT')
    const hash = suiteHash(suite)
    const baseline = baselineId ? await read(baselineId) : null
    if (baseline && (baseline.schema !== 1 || baseline.mode !== mode || baseline.suiteHash !== hash ||
      baseline.status !== 'completed' || baseline.summary.error || baseline.results.length !== baseline.planned)) {
      throw Error('请使用相同模式、相同用例集且无执行错误的基线')
    }
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (active || disposed) return response({ error: '已有评测正在运行或插件正在卸载' }, 409)
    const id = Date.now() + '-' + randomUUID()
    const started = new Date().toISOString()
    const planned = suite.trials * suite.cases.length
    const report = { schema: 1, id, started, label, mode, suite, suiteHash: hash, planned, baselineId, results: [] }
    const abort = new AbortController()
    active = { id, label, started, mode, done: 0, planned }
    const done = execute(ctx, report, baseline, active, { instanceId, port }, abort.signal)
      .then(async () => {
        const temp = join(root, id + '.tmp')
        await writeFile(temp, JSON.stringify(report), { flag: 'wx', mode: 0o600 })
        await rename(temp, join(root, id + '.json'))
      })
      .catch(e => {
        report.status = report.gate = 'error'
        report.message = '整理或保存报告失败，当前结果仅留在内存中。' + errorText(e)
      })
      .finally(() => { latest = report; active = null; job = undefined })
    job = { abort, done }
    return response({ id, planned }, 202)
  }

  function route(path, method, handler) {
    ctx.connection.fetch.register({
      path: '/api/eval/' + path, methods: [method], requestBody: 'buffered',
      async fetch(request) {
        try {
          if (method === 'GET') return await handler(new URL(request.url).searchParams)
          if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
            return response({ error: '仅接受 application/json' }, 415)
          }
          const text = await request.text()
          if (Buffer.byteLength(text) > 512 * 1024) return response({ error: '请求超过 512 KB' }, 413)
          return await handler(JSON.parse(text))
        } catch (e) {
          return response({ error: e.code === 'ENOENT' ? '找不到报告' : errorText(e) }, e.code === 'ENOENT' ? 404 : 400)
        }
      }
    })
  }

  route('status', 'GET', async query => {
    if (latest === undefined) {
      const first = (await recent())[0]
      const saved = first ? await read(first) : null
      if (latest === undefined) latest = saved
    }
    return response({ instanceId, desktopEnabled, active, latest: latest && query.has('brief') ? brief(latest) : latest })
  })
  route('sample', 'GET', () => response(sample))
  route('report', 'GET', async query => response(await read(query.get('id'))))
  route('history', 'GET', async () => {
    const entries = []
    for (const id of await recent()) entries.push(brief(await read(id)))
    return response(entries)
  })
  route('run', 'POST', start)
  route('cancel', 'POST', input => {
    if (!job || input?.id !== active.id) return response({ error: '任务已结束或 ID 不符' }, 409)
    job.abort.abort()
    return response({ accepted: true })
  })
  ctx.effect(() => async () => {
    disposed = true
    job?.abort.abort()
    await job?.done
  })
}
