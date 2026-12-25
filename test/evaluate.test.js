import assert from 'node:assert/strict'
import test from 'node:test'
import { compare, grade, summarize, suiteHash, validateRun } from '../src/evaluate.js'
import { readFileSync } from 'node:fs'

const suite = JSON.parse(readFileSync(new URL('../examples/smoke.json', import.meta.url)))
const input = { label: 'test', mode: 'agent', suite }
const turns = [
  { answer: 'before', visibleText: 'before', tools: [{ name: 'lookup', ok: true }], durationMs: 100, tokens: 12 },
  { answer: 'yes', visibleText: 'different', tools: [{ name: 'bash', ok: false }], durationMs: 400, tokens: 8 }
]

test('reject empty, unknown, misspelled, unbounded or duplicated cases before model use', () => {
  assert.doesNotThrow(() => validateRun(input))
  const c = suite.cases[0]
  for (const cases of [[], [c,c], [{ ...c, expect: {} }], [{ ...c, prompts: [' '] }],
    [{ ...c, expect: { contain: ['pong'] } }], [{ ...c, cwd: '/home' }], [{ ...c, expect: { maxTokens: -1 } }]]) {
    assert.throws(() => validateRun({ ...input, suite: { ...suite, cases } }))
  }
  for (const change of [{ mode: 'unsafe' }, { suite: { ...suite, trials: 200 } }, { label: '' }]) {
    assert.throws(() => validateRun({ ...input, ...change }))
  }
})

test('score the final answer, all turn resources and successful versus attempted tools separately', () => {
  const result = grade(turns, { contains: ['yes'], excludes: ['before'], requireTools: ['lookup'],
    maxDurationMs: 500, maxTokens: 20, maxToolCalls: 2 }, 'agent')
  assert.deepEqual(result, { status: 'pass', failures: [], durationMs: 500, tokens: 20 })
  const failed = grade(turns, { equals: 'no', requireTools: ['bash'], forbidTools: ['bash'],
    maxDurationMs: 499, maxTokens: 19, maxToolCalls: 1 }, 'agent')
  assert.equal(failed.failures.length, 6)
  assert.equal(failed.status, 'fail')
  assert.throws(() => grade([{ ...turns[0], tokens: null }], { maxTokens: 100 }, 'agent'))
})

test('Desktop asserts the rendered answer independently from the Host answer', () => {
  assert.equal(grade(turns, { equals: 'yes' }, 'desktop').status, 'fail')
  assert.throws(() => grade([{ ...turns[0], visibleText: '' }], { contains: ['before'] }, 'desktop'))
})

test('JSON ignores object key order, retains types, and rejects malformed responses', () => {
  const expected = { jsonEquals: { one: 1, array: [false] } }
  const run = answer => grade([{ ...turns[0], answer }], expected, 'agent').status
  assert.equal(run('{"array":[false],"one":1}'), 'pass')
  assert.equal(run('{"array":[false],"one":"1"}'), 'fail')
  assert.equal(run('answer'), 'fail')
  assert.equal(suiteHash({ a: 1, b: 2 }), suiteHash({ b: 2, a: 1 }))
  assert.notEqual(suiteHash({ a: [1, 2] }), suiteHash({ a: [2, 1] }))
})

test('per-case regressions remain visible when the aggregate is flat', () => {
  function report(statuses) {
    const results = statuses.map((status, i) => ({ id: i < 2 ? 'a' : 'b', status, tokens: 1, durationMs: i }))
    return { id: 'test', schema: 1, planned: 4, mode: 'agent', suiteHash: 'abc', status: 'completed', results, summary: summarize(results) }
  }
  const a = report(['pass', 'pass', 'fail', 'pass'])
  const b = report(['pass', 'fail', 'pass', 'pass'])
  const diff = compare(a, b)
  assert.equal(diff.passRateDelta, 0)
  assert.deepEqual(diff.regressions, [{ id: 'a', before: 2, after: 1, trials: 2 }])
  assert.equal(diff.improvements[0].id, 'b')
  for (const bad of [{ mode: 'desktop' }, { suiteHash: 'def' }, { status: 'cancelled' }, { planned: 5 }]) {
    assert.throws(() => compare(a, { ...b, ...bad }))
  }
  assert.throws(() => compare(a, report(['error','pass','fail','pass'])))
  assert.equal(summarize([]).passRate, null)
})
