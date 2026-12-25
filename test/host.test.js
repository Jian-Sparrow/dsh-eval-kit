import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { apply } from '../src/index.js'

async function setup(t, controller) {
  const previous = { DSH_HOME: process.env.DSH_HOME, DSH_EVAL_CDP_PORT: process.env.DSH_EVAL_CDP_PORT }
  const home = await mkdtemp(join(tmpdir(), 'eval-unit-'))
  process.env.DSH_HOME = home
  delete process.env.DSH_EVAL_CDP_PORT
  t.after(async () => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await rm(home, { recursive: true, force: true })
  })
  const routes = new Map()
  apply({
    sessionController: controller,
    connection: { fetch: { register: route => routes.set(route.path, route.fetch) } },
    effect: fn => t.after(fn())
  })
  return async (path, body) => {
    const request = new Request('http://localhost/api/eval/' + path, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    })
    return routes.get(new URL(request.url).pathname)(request)
  }
}
const data = { mode: 'agent', label: 'unit', suite: { name: 'test', cases: [{ id: 'one', prompts: ['hi'], expect: { equals: 'ok' } }] } }
async function finished(req) {
  for (let i = 0; i < 100; i++) {
    const status = await (await req('status')).json()
    if (!status.active) return status.latest
    await sleep(10)
  }
  throw Error('test run did not settle')
}

test('validates requests before dispatch, rejects parallel jobs and refuses a mismatched cancel', async t => {
  const ready = Promise.withResolvers()
  const req = await setup(t, { create: () => { ready.resolve(); return new Promise(() => {}) } })
  assert.equal((await req('run', { ...data, mode: 'desktop' })).status, 400)
  assert.equal((await req('run', { ...data, suite: {} })).status, 400)
  assert.equal((await req('report?id=../foo')).status, 400)
  const { id } = await (await req('run', data)).json()
  await ready.promise
  assert.equal((await req('run', data)).status, 409)
  assert.equal((await req('cancel', { id: 'invalid' })).status, 409)
  assert.equal((await req('cancel', { id })).status, 200)
  const report = await finished(req)
  assert.equal(report.status, 'cancelled')
  assert.equal(report.gate, 'error')
  assert.equal((await req('run', { ...data, baselineId: id })).status, 400)
})

test('all trials have their own workspace and infrastructure errors cannot pass', async t => {
  const paths = new Set()
  const req = await setup(t, { create: ({ cwd }) => {
    paths.add(cwd)
    throw Error('no route')
  } })
  const { id } = await (await req('run', { ...data, suite: { ...data.suite, trials: 3 } })).json()
  const report = await finished(req)
  assert.equal(paths.size, 3)
  assert.equal(report.summary.error, 3)
  assert.equal(report.gate, 'error')
  assert.equal(report.summary.tokens, null)
  assert.equal((await (await req('history')).json())[0].id, id)
  assert.deepEqual(await (await req('report?id=' + id)).json(), report)
})
