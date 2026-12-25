import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchWebScaffold } from 'dsh-web-scaffold'
import { prepareElectron, checkElectron } from './electron.js'

const toolName = 'eval_fixture_lookup'
let invocations = 0

function lookup() {
  const id = 'lookup-1'
  return {
    kind: 'chunks',
    chunks: [
      { type: 'block-start', index: 0, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 0, id, name: toolName, argumentsDelta: '{}' },
      { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: toolName, arguments: '{}' } },
      { type: 'usage', usage: { inputTokens: 16, outputTokens: 4 } },
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ],
  }
}

function reply(text) {
  return {
    kind: 'chunks',
    chunks: [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'block-end', index: 0, block: { type: 'text', text } },
      { type: 'usage', usage: { inputTokens: 16, outputTokens: 4 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  }
}

let app
const judgment = { score: 90, reason: '回答满足要求' }
beforeAll(async () => {
  if (process.env.DSH_SNAPSHOT !== 'replay' || process.env.DEEPSEEK_API_KEY) throw new Error('Run with node integration/run.mjs')
  if (process.env.EVAL_ELECTRON) await prepareElectron()
  const replayOverride = join(tmpdir(), 'replay.override.json')
  await writeFile(replayOverride, JSON.stringify([lookup(), reply('first'), reply('pong')]))
  app = await launchWebScaffold({
    profile: { hmr: false, packages: [{ dir: process.env.EVAL_BUNDLE_DIR || resolve(import.meta.dirname, '..'), enabled: true }] },
    replayFixture: join(tmpdir(), 'override-only.jsonl'),
    replayOverride,
  })
  app.ctx.on('llm/stream', async function* (request, next) {
    if (request.sessionId !== undefined) {
      yield* next()
      return
    }
    expect(request.tools).toBeUndefined()
    expect(request.system).toContain('有明确答复')
    expect(request.messages[0].content[0].text).toContain('pong')
    yield* reply(JSON.stringify(judgment)).chunks
  })
  app.ctx.tools.register({
    name: toolName,
    description: 'Provides a deterministic answer for this isolated session.',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute() {
      invocations++
      return 'first'
    },
  })
})
afterAll(async () => { await app?.close() })

async function status() {
  const response = await app.hostFetch('/api/eval/status')
  expect(response.status).toBe(200)
  return response.json()
}

it.skipIf(!!process.env.EVAL_ELECTRON)('runs two turns through the installed plugin and the DSH Agent Loop with scripted model output', async () => {
  expect(await status()).toMatchObject({ instanceId: expect.any(String), active: null, latest: null })
  const response = await app.hostFetch('/api/eval/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode: 'agent',
      label: 'replay',
      suite: {
        name: 'smoke',
        judge: { provider: 'deepseek-official', model: 'deepseek-v4-flash', minScore: 80 },
        cases: [{ id: 'ping', prompts: ['ping', 'again'], expect: { equals: 'pong', requireTools: [toolName], rubric: '有明确答复' } }],
      },
    }),
  })
  expect(response.status).toBe(202)
  const { id } = await response.json()
  expect(id).toEqual(expect.any(String))
  await expect.poll(async () => (await status()).latest?.id, { timeout: 30_000 }).toBe(id)
  const { latest } = await status()
  expect(latest.results).toHaveLength(1)
  expect(latest.results[0]).toMatchObject({
    status: 'pass',
    judgment: { ...judgment, tokens: 20 },
    tokens: 60,
    turns: [{ answer: 'first', tools: [{ name: toolName, ok: true }] }, { answer: 'pong', tools: [] }],
  })
  expect(invocations).toBe(1)
})

it.skipIf(!process.env.EVAL_ELECTRON)('drives the real DSH composer over CDP inside an isolated Electron window', async () => {
  await checkElectron(app, expect)
  expect(invocations).toBe(1)
})

it.skipIf(process.env.DSH_TEST_WEB !== '1')('opens the evaluation page in the DSH Web sidebar', async () => {
  const require = createRequire(join(process.env.DSH_SOURCE, 'apps/web/package.json'))
  const { chromium } = require('playwright')
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } })
    await page.route('**/*', route => new URL(route.request().url()).origin === app.baseUrl ? route.continue() : route.abort())
    await page.goto(app.authenticatedUrl)
    try {
      await page.getByRole('button', { name: '评测中心', exact: true }).click({ timeout: 20_000 })
      await page.getByRole('button', { name: '运行评测', exact: true }).waitFor({ state: 'visible', timeout: 10_000 })
      await page.getByRole('heading', { name: /replay/ }).waitFor({ state: 'visible', timeout: 10_000 })
    } finally {
      if (process.env.DSH_TEST_SCREENSHOT) await page.locator('.ev-page').screenshot({ path: process.env.DSH_TEST_SCREENSHOT, scale: 'css' })
    }
  } finally {
    await browser.close()
  }
})
