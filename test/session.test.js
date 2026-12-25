import assert from 'node:assert/strict'
import test from 'node:test'
import { runSession } from '../src/session.js'

const options = { cwd: '/eval', agentPreset: 'standard', prompts: ['问题'], timeoutMs: 1500 }
const text = value => ({ type: 'text', text: value })

// Model the Host's inclusive cursor, exclusive beforeSeq, and durable wrappers.
function fixture() {
  return {
    sessions: 0, prompts: [], pages: [], cancelled: [], turns: 0,
    create(request) {
      assert.deepEqual(request, { cwd: options.cwd, agentPreset: options.agentPreset })
      this.log = []
      this.turns = 0
      this.sessionId = 'case-' + ++this.sessions
      return { sessionId: this.sessionId, agentPreset: request.agentPreset }
    },
    append(type, data) {
      this.log.push({ seq: this.log.length, type, data })
    },
    state({ sessionId }, signal) {
      assert.equal(sessionId, this.sessionId)
      signal.throwIfAborted()
      return { cursor: this.log.length - 1, running: false, pendingInput: [] }
    },
    prompt(request, signal) {
      signal.throwIfAborted()
      assert.equal(request.sessionId, this.sessionId)
      assert.equal(request.mode, 'queue')
      this.prompts.push(request)
      this.submit(request.content, request.requestId)
      return { accepted: true }
    },
    submit(content, rpcId) {
      const turn = ++this.turns
      this.append('turn/start', { turn })
      this.append('user/message', { source: { kind: 'user', rpcId }, content })
      this.append('user/message', { source: { kind: 'runtime-context' }, content: [text('private context')] })
      this.steps?.(turn)
      this.append('assistant/message', {
        turn, step: 2, usage: { inputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 1, outputTokens: 2, reasoningTokens: 1 },
        message: { content: [{ type: 'reasoning', text: 'private thought' }, text('答案'), text(String(turn))] },
      })
      this.append('turn/end', { turn, reason: { kind: 'completed' } })
    },
    wait(request, signal) {
      return { reason: 'idle', state: this.state(request, signal), output: { records: [], truncated: true } }
    },
    events({ address, throughSeq, beforeSeq = throughSeq + 1 }, signal) {
      signal.throwIfAborted()
      assert.deepEqual(address, { kind: 'session', sessionId: this.sessionId })
      this.pages.push({ throughSeq, beforeSeq })
      const start = Math.max(0, beforeSeq - 4)
      const records = this.log.slice(start, beforeSeq).map(event => ({ type: 'event', event }))
      return { records, cursor: throughSeq, hasMore: start > 0 }
    },
    cancel({ sessionId }) { this.cancelled.push(sessionId) },
  }
}

test('one new session per case, fresh request ids and distinct evidence for repeated prompts', async () => {
  const host = fixture()
  const result = await runSession(host, { ...options, prompts: ['问题', '问题'] })
  assert.equal(result.sessionId, 'case-1')
  assert.equal(result.agentPreset, 'standard')
  assert.ok(host.prompts[0].requestId)
  assert.notEqual(host.prompts[0].requestId, host.prompts[1].requestId)
  assert.deepEqual(host.prompts[0].content, [text('问题')])
  assert.deepEqual(host.pages.map(page => page.throughSeq), [4, 4, 9, 9])
  assert.deepEqual(result.turns.map(({ durationMs, ...turn }) => {
    assert.ok(durationMs >= 0)
    return turn
  }), [
    { turn: 1, answer: '答案1', tokens: 10, tools: [] },
    { turn: 2, answer: '答案2', tokens: 10, tools: [] },
  ])
  const next = await runSession(host, options)
  assert.equal(next.sessionId, 'case-2')
  assert.deepEqual(host.cancelled, [])
})

test('parallel native calls and nested PTC calls retain order, failures and only public evidence', async () => {
  const host = fixture()
  host.steps = function (turn) {
    this.append('assistant/attempt', {
      turn, step: 1, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { totalTokens: 5 } } }],
    })
    this.append('assistant/message', {
      turn, step: 1, usage: { inputTokens: 12, outputTokens: 7, totalTokens: 25 },
      message: { content: [text('private intermediate answer')] },
    })
    this.append('tool/call', { callId: 'a', name: 'run_code', arguments: 'private program' })
    this.append('tool/call', { callId: 'b', name: 'search' })
    this.append('tool/result', { message: { toolCallId: 'b', isError: true } })
    this.append('tool/ptc-dispatch-start', { subCallId: 'a:1', name: 'lookup' })
    this.append('tool/ptc-dispatch-start', { subCallId: 'a:2', name: 'lookup' })
    this.append('tool/ptc-dispatch', { subCallId: 'a:2', name: 'lookup', isError: true })
    this.append('tool/ptc-dispatch', { subCallId: 'a:1', name: 'lookup', isError: false, content: [text('private result')] })
    this.append('tool/result', { message: { toolCallId: 'a' } })
    const replaced = this.log.at(-1).seq
    this.append('tool/result', { message: { toolCallId: 'a' } })
    this.log.at(-1).surfaceOp = { op: 'replace', startSeq: replaced, endSeq: replaced }
  }
  const result = await runSession(host, options)
  assert.equal(result.turns[0].tokens, 40)
  assert.deepEqual(result.turns[0].tools, [
    { name: 'run_code', ok: true }, { name: 'search', ok: false },
    { name: 'lookup', ok: true }, { name: 'lookup', ok: false },
  ])
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('missing usage in any step makes total unknown', async () => {
  const host = fixture()
  host.steps = function (turn) { this.append('assistant/attempt', { turn, step: 1, stream: [] }) }
  const result = await runSession(host, options)
  assert.equal(result.turns[0].tokens, null)
})

test('Desktop waits through early idle, uses actual input and reads the final rendered step', async () => {
  const host = fixture()
  let sent
  let polls = 0
  host.wait = function (request, signal) {
    if (++polls === 2) this.submit([text(sent.prompt)], 'ui-request-id')
    return { reason: 'idle', state: this.state(request, signal) }
  }
  const desktop = {
    async send(input) { sent = input },
    async read(input) {
      assert.equal(input.signal, sent.signal)
      assert.deepEqual(input, { sessionId: 'case-1', turn: 1, step: 2, answer: '答案1', signal: sent.signal })
      return '答案 1'
    },
  }
  const result = await runSession(host, { ...options, desktop })
  assert.deepEqual(host.prompts, [])
  assert.equal(polls, 2)
  assert.equal(result.turns[0].visibleText, '答案 1')
})

test('Desktop refuses a different submitted question and a missing rendered answer', async () => {
  for (const wrong of [true, false]) {
    const host = fixture()
    const desktop = {
      send({ prompt }) { host.submit([text(wrong ? 'unrelated question' : prompt)], 'ui') },
      read() { return '  ' },
    }
    await assert.rejects(runSession(host, { ...options, desktop }), wrong ? /user\/message/ : /Desktop answer/)
  }
})

test('invalid ownership, event gaps, and incomplete turns cannot score as answers', async () => {
  for (const [mutate, expected] of [
    [log => { log[1].data.source.rpcId = 'wrong' }, /user\/message/],
    [log => { log[3].data.interrupted = true }, /final DSH/],
    [log => { log[3].data.turn = 99 }, /final DSH/],
    [log => { log[3].data.message.content = [] }, /Empty/],
    [log => { log[3].seq++ }, /history/],
    [log => { log.pop() }, /boundaries/],
    [log => { log.at(-1).data.reason.kind = 'max-tokens' }, /max-tokens/],
  ]) {
    const host = fixture()
    host.wait = function (request, signal) {
      mutate(this.log)
      return { reason: 'idle', state: this.state(request, signal) }
    }
    await assert.rejects(runSession(host, options), expected)
  }
})

test('wait failures cancel just the owned session and preserve prior turns', async () => {
  for (const reason of ['timeout', 'input-required']) {
    const host = fixture()
    const wait = host.wait.bind(host)
    host.wait = (...args) => host.turns === 2 ? { reason } : wait(...args)
    await assert.rejects(runSession(host, { ...options, prompts: ['a', 'b', 'c'] }), error => {
      assert.match(error.message, new RegExp(reason))
      assert.equal(error.sessionId, 'case-1')
      assert.deepEqual(error.turns.map(turn => turn.answer), ['答案1'])
      return true
    })
    assert.equal(host.prompts.length, 2)
    assert.deepEqual(host.cancelled, ['case-1'])
  }
})

test('deadline and caller abort also work when a Desktop action ignores the signal', async () => {
  for (const callerAbort of [false, true]) {
    const host = fixture()
    const caller = new AbortController()
    const started = Promise.withResolvers()
    const desktop = { send({ signal }) { started.resolve(signal); return new Promise(() => {}) } }
    const run = runSession(host, { ...options, desktop, signal: caller.signal, timeoutMs: 50 })
    const turnSignal = await started.promise
    if (callerAbort) caller.abort(new Error('caller cancelled'))
    await assert.rejects(run, callerAbort ? /caller cancelled/ : /timeout/)
    assert.equal(turnSignal.aborted, true)
    assert.deepEqual(host.cancelled, ['case-1'])
  }
})

test('an admission settling after cancellation cannot restart generation unattended', async () => {
  const host = fixture()
  const caller = new AbortController()
  const admitted = Promise.withResolvers()
  const started = Promise.withResolvers()
  host.prompt = () => { started.resolve(); return admitted.promise }
  const run = runSession(host, { ...options, signal: caller.signal })
  await started.promise
  caller.abort()
  await assert.rejects(run, /abort/i)
  assert.deepEqual(host.cancelled, ['case-1'])
  admitted.resolve({ accepted: true })
  await admitted.promise
  assert.deepEqual(host.cancelled, ['case-1', 'case-1'])
})

test('a preset mismatch or a rejected prompt never leads to scoring', async () => {
  const host = fixture()
  const create = host.create.bind(host)
  host.create = request => ({ ...create(request), agentPreset: 'other' })
  await assert.rejects(runSession(host, options), /preset mismatch/)
  assert.equal(host.prompts.length, 0)
  host.create = create
  host.prompt = () => ({ accepted: false })
  host.cancel = () => { throw new Error('session disposed') }
  await assert.rejects(runSession(host, options), /rejected the prompt/)
})

test('a busy session cannot accept a new evaluation prompt', async () => {
  const host = fixture()
  host.state = () => ({ cursor: 2, running: true })
  await assert.rejects(runSession(host, options), /not ready/)
  assert.equal(host.prompts.length, 0)
})

test('bad prompts or pre-abort do not create sessions', async () => {
  const host = fixture()
  for (const prompts of [[], [''], ['valid', null], 'wrong']) {
    await assert.rejects(runSession(host, { ...options, prompts }), /prompts/)
  }
  await assert.rejects(runSession(host, { ...options, timeoutMs: 0 }), /timeoutMs/)
  await assert.rejects(runSession(host, { ...options, signal: AbortSignal.abort() }), /abort/i)
  assert.equal(host.sessions, 0)
})
