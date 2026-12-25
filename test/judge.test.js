import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { validateRun } from '../src/evaluate.js'
import { assessRubric } from '../src/judge.js'

const suite = JSON.parse(readFileSync(new URL('../examples/rubric.json', import.meta.url)))
const judge = suite.judge
const item = suite.cases[0]
const turns = [{ visibleText: '对话内容', answer: 'hidden', tools: [{ name: 'internal' }] }]
function assess(text, finish = 'stop') {
  const llm = { async *stream(options) {
    assert.equal(options.tools, undefined)
    assert.equal(options.sessionId, undefined)
    assert.ok(!JSON.stringify(options).includes('internal'))
    assert.ok(!JSON.stringify(options).includes('hidden'))
    assert.equal(options.model, judge.model)
    yield { type: 'block-end', block: { type: 'reasoning', text: 'ignored' } }
    yield { type: 'block-end', block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 15, outputTokens: 7 } }
    yield { type: 'finish', reason: { kind: finish } }
  } }
  return assessRubric(llm, judge, item, turns, 1000, new AbortController().signal)
}
test('a rubric requires an explicit judge and an integer threshold', () => {
  const run = { label: 'test', mode: 'agent', suite }
  assert.doesNotThrow(() => validateRun(run))
  for (const value of [undefined, { ...judge, minScore: 120 }]) {
    assert.throws(() => validateRun({ ...run, suite: { ...suite, judge: value } }))
  }
})
test('only public dialogue reaches the judge, which has no tools or session', async () => {
  const text = '{"score":65,"reason":"缺少代价说明"}'
  assert.deepEqual(await assess(text), { score: 65, reason: '缺少代价说明', tokens: 22 })
  await assert.rejects(assess(text, 'length'))
  for (const value of ['broken', '{}', 'null', '{"score":101,"reason":"a"}']) await assert.rejects(assess(value))
})
