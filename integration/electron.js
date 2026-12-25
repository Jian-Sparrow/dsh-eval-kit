import { createServer } from 'node:net'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

export async function prepareElectron() {
  const source = await readFile(join(process.env.DSH_SOURCE, 'apps/desktop/src/web-document.ts'), 'utf8')
  await writeFile(join(tmpdir(), 'web-document.mjs'), stripTypeScriptTypes(source))
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  process.env.DSH_EVAL_CDP_PORT = String(probe.address().port)
  probe.close()
  await once(probe, 'close')
}

export async function checkElectron(app, expect) {
  const port = process.env.DSH_EVAL_CDP_PORT
  const runtime = spawn(process.env.EVAL_ELECTRON, [
    '--lang=zh-CN', '--disable-background-networking', '--disable-component-update', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port,
    join(import.meta.dirname, 'renderer.cjs'),
  ], {
    env: { ...process.env, EVAL_LOOPBACK: app.authenticatedUrl, LANG: 'zh_CN.UTF-8' },
    stdio: 'inherit'
  })
  let browser
  try {
    await expect.poll(async () => {
      if (runtime.exitCode !== null) return false
      try { return (await fetch('http://127.0.0.1:' + port + '/json/version')).ok }
      catch { return false }
    }, { timeout: 15000 }).toBe(true)
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true })
    const context = browser.contexts()[0]
    const page = context.pages()[0] ?? await context.waitForEvent('page')
    page.on('pageerror', e => console.error('Renderer error', e.message.slice(0, 200)))
    await page.getByRole('button', { name: '评测中心', exact: true }).click({ timeout: 20000 })
    await page.waitForFunction(() => !!window.__dshEval?.instanceId, null, { timeout: 6000 })
    const suite = { name: '多轮问答与工具调用', cases: [
      { id: 'renderer', prompts: ['请查询序号为 1 的记录。\n只返回记录内容。', '请回复小写的 pong。\n\n不要附加标点。'], expect: { equals: 'pong', requireTools: ['eval_fixture_lookup'] } }
    ] }
    await page.locator('.ev-config select').first().selectOption('desktop')
    await page.locator('.ev-config input').fill('renderer-replay')
    await page.getByLabel('用例集 JSON').fill(JSON.stringify(suite, null, 2))
    await page.getByRole('button', { name: '运行评测', exact: true }).click()
    let report
    for (let i = 0; i < 150; i++) {
      report = (await (await app.hostFetch('/api/eval/status')).json()).latest
      if (report) break
      await sleep(200)
    }
    if (report?.gate !== 'pass') {
      console.error('Renderer check', report?.message, report?.results[0]?.failures, await page.evaluate(() => ({
        visibility: document.visibilityState, text: document.body.innerText.slice(-420),
        steps: [...document.querySelectorAll('[data-chat-flow-kind]')].map(n => n.dataset.chatAnchorKey),
      })))
    }
    expect(report).toMatchObject({ mode: 'desktop', gate: 'pass', results: [
      { status: 'pass', tokens: 60, turns: [
        { answer: 'first', visibleText: 'first', tools: [{ name: 'eval_fixture_lookup', ok: true }] },
        { answer: 'pong', visibleText: 'pong' }
      ] }
    ] })
    expect(page.isClosed()).toBe(false)
    await page.getByRole('button', { name: '评测中心', exact: true }).click({ timeout: 5000 })
    await page.getByRole('heading', { name: /renderer-replay/ }).waitFor({ timeout: 5000 })
    await page.locator('details summary').filter({ hasText: 'renderer' }).click()
    if (process.env.DSH_TEST_SCREENSHOT) {
      await page.locator('.ev-page section').scrollIntoViewIfNeeded()
      await page.locator('.ev-page').screenshot({ path: process.env.DSH_TEST_SCREENSHOT, scale: 'css' })
    }
  } finally {
    await browser?.close()
    if (runtime.exitCode === null) {
      runtime.kill()
      await Promise.race([once(runtime, 'exit'), sleep(2000)])
    }
  }
}
