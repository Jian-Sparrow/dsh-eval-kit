import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchWebScaffold } from 'dsh-web-scaffold'

const plugin = process.env.EVAL_BUNDLE_DIR || resolve(import.meta.dirname, '..')

async function runCli(app, suite, expectedExit, ...args) {
  // The scaffold serves the CLI in this event loop, so the subprocess must be asynchronous.
  const { code, stdout, stderr } = await new Promise((resolveRun, reject) => {
    execFile(process.execPath, [join(plugin, 'bin/eval.js'), suite, ...args], {
      env: { DSH_EVAL_WEB_URL: app.authenticatedUrl, SystemRoot: process.env.SystemRoot },
      timeout: 20_000,
      killSignal: 'SIGKILL',
    }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') return reject(error)
      resolveRun({ code: error?.code ?? 0, stdout, stderr })
    })
  })
  expect(code, stderr).toBe(expectedExit)
  return JSON.parse(stdout)
}

it('returns CLI exit 1 and identifies the regressed case when the new answer changes case', async () => {
  if (process.env.DSH_SNAPSHOT !== 'replay' || process.env.DEEPSEEK_API_KEY) throw new Error('Run with node integration/run.mjs')
  const suite = join(tmpdir(), 'cli-suite.json')
  await writeFile(suite, JSON.stringify({
    name: 'exact case',
    cases: [{ id: 'ping', prompts: ['Reply exactly pong in lowercase.'], expect: { equals: 'pong' } }],
  }))
  const replayOverride = join(tmpdir(), 'cli-replay.override.json')
  await writeFile(replayOverride, JSON.stringify([{ kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'pong' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'pong' } },
    { type: 'usage', usage: { inputTokens: 16, outputTokens: 4 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ] }]))
  const app = await launchWebScaffold({
    profile: { hmr: false, packages: [{ dir: plugin, enabled: true }] },
    replayFixture: join(tmpdir(), 'cli-override-only.jsonl'),
    replayOverride,
    // DSH assigns scripts to new sessions in order. Its shipped text-turn replies with uppercase PONG.
    replayChildFixtures: [join(process.env.DSH_SOURCE, 'snapshots/session/text-turn/session.v1.jsonl')],
  })
  try {
    const baseline = await runCli(app, suite, 0, 'baseline')
    expect(baseline).toMatchObject({
      id: expect.any(String), gate: 'pass', status: 'completed', summary: { passRate: 1, error: 0 },
      results: [{ status: 'pass', turns: [{ answer: 'pong' }] }],
    })
    const candidate = await runCli(app, suite, 1, 'candidate', baseline.id)
    expect(candidate).toMatchObject({
      gate: 'fail', status: 'completed', summary: { passRate: 0, error: 0 },
      results: [{ status: 'fail', turns: [{ answer: 'PONG' }] }],
      comparison: {
        id: baseline.id, passRateDelta: -1, improvements: [],
        regressions: [{ id: 'ping', before: 1, after: 0, trials: 1 }],
      },
    })
    expect(candidate.results[0].sessionId).not.toBe(baseline.results[0].sessionId)
  } finally {
    await app.close()
  }
})
