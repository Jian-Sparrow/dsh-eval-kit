import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

// DSH 0.3.0-rc.3 Host API. Keep the SessionController receiver on every call.
// create() has no signal; prompt() checks its signal only before admission.
async function bounded(parent, timeoutMs, work) {
  const deadline = new AbortController()
  const signal = parent ? AbortSignal.any([parent, deadline.signal]) : deadline.signal
  signal.throwIfAborted()
  const timer = setTimeout(() => deadline.abort(new Error(`DSH timeout (${timeoutMs} ms)`)), timeoutMs)
  const { promise, reject } = Promise.withResolvers()
  const abort = () => reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([promise, work(signal)])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

// wait().output contains only assistant records, newest first. Pin the full
// history to the same cursor, paging backwards to the pre-prompt watermark.
async function readEvents(controller, sessionId, afterSeq, throughSeq, signal) {
  if (!Number.isSafeInteger(throughSeq) || throughSeq < afterSeq) throw new Error('Invalid DSH cursor')
  const pages = []
  let end = throughSeq + 1
  while (end > afterSeq + 1) {
    signal.throwIfAborted()
    const page = await controller.events({
      address: { kind: 'session', sessionId }, throughSeq, maxMessages: 64,
      ...(pages.length ? { beforeSeq: end } : {}),
    }, signal)
    const events = page.records.map(record => record.event)
    end -= events.length
    if (!events.length || events.some((event, i) => event.seq !== end + i)
      || (!page.hasMore && end > afterSeq + 1)) {
      throw new Error('Incomplete DSH event history')
    }
    // A compaction replacement of an earlier tool result is not a new call.
    pages.push(events.filter(event => event.seq > afterSeq && event.surfaceOp?.op !== 'replace'))
  }
  return pages.reverse().flat()
}

function textOf(message) {
  return message.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

// Count all steps and recorded retries. DSH separates the two cache buckets
// from inputTokens, while reasoningTokens is a subset of outputTokens.
function tokensFor(events) {
  let tokens = 0
  for (const { type, data } of events) {
    if (type !== 'assistant/message' && type !== 'assistant/attempt') continue
    const usage = data.usage ?? data.stream?.findLast(
      item => item.type === 'chunk' && item.chunk.type === 'usage',
    )?.chunk.usage
    if (!usage) return null
    const count = usage.totalTokens ?? (usage.inputTokens + usage.outputTokens
      + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0))
    if (!Number.isSafeInteger(count) || count < 0) return null
    tokens += count
  }
  return tokens
}

// Preserve start order even when parallel calls settle in reverse order.
function toolsFor(events) {
  const tools = []
  const pending = new Map()
  for (const { type, data } of events) {
    if (type === 'tool/call' || type === 'tool/ptc-dispatch-start') {
      const tool = { name: data.name, ok: false }
      tools.push(tool)
      pending.set(data.subCallId ?? data.callId, tool)
    } else if (type === 'tool/result' || type === 'tool/ptc-dispatch') {
      const id = data.subCallId ?? data.message.toolCallId
      const tool = pending.get(id)
      if (!tool) throw new Error('Unmatched DSH tool result')
      tool.ok = !(data.error || data.isError || data.message?.isError)
      pending.delete(id)
    }
  }
  return tools
}

function completedTurn(events, prompt, requestId) {
  const users = events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')
  const end = events.find(event => event.type === 'turn/end')
  if (end && end.data.reason.kind !== 'completed') {
    throw new Error(`DSH turn ended with ${end.data.reason.kind}`)
  }
  // Electron can return from Enter before its submission reaches the Host.
  if (!requestId && users.length === 0 && !end) return null
  const user = users[0]
  const normalize = value => value.trim().replace(/\r\n?/g, '\n')
  if (users.length !== 1 || (requestId && user.data.source.rpcId !== requestId)
    || normalize(textOf(user.data)) !== normalize(prompt)) {
    throw new Error('DSH user/message does not match the submitted prompt')
  }
  const starts = events.filter(event => event.type === 'turn/start')
  const turn = starts[0]?.data.turn
  if (starts.length !== 1 || !end || starts[0].seq >= user.seq || end.seq <= user.seq
    || end.data.turn !== turn || !Number.isSafeInteger(turn)) {
    throw new Error('Missing or ambiguous DSH turn boundaries')
  }
  const body = events.filter(event => event.seq > user.seq && event.seq < end.seq)
  const last = body.findLast(event => event.type === 'assistant/message')
  if (!last || last.data.turn !== turn || last.data.interrupted) {
    throw new Error('Missing final DSH assistant message')
  }
  const answer = textOf(last.data.message)
  if (!answer.trim()) throw new Error('Empty DSH assistant answer')
  const routes = []
  for (const event of events) {
    if (event.type !== 'request/header') continue
    const { provider, model } = event.data.header.config
    if (routes.at(-1)?.provider !== provider || routes.at(-1)?.model !== model) routes.push({ provider, model })
  }
  return { turn, step: last.data.step, answer, tokens: tokensFor(body), tools: toolsFor(body),
    ...(routes.length ? { routes } : {}) }
}

// Cancelling wait alone never stops DSH generation. cancel is synchronous.
function cancel(controller, sessionId) {
  try { controller.cancel({ sessionId }) } catch { /* Keep the original failure. */ }
}

async function runTurn(controller, sessionId, prompt, desktop, timeoutMs, signal) {
  const start = performance.now()
  const state = await controller.state({ sessionId }, signal)
  const afterSeq = state.cursor
  if (!Number.isSafeInteger(afterSeq) || afterSeq < -1 || state.running || state.pendingInput?.length) {
    throw new Error('DSH session is not ready for a new turn')
  }
  signal.throwIfAborted()
  const requestId = desktop ? undefined : randomUUID()
  if (desktop) {
    await desktop.send({ sessionId, prompt, signal })
  } else {
    const receipt = await controller.prompt({
      requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: prompt }],
    }, signal)
    // Admission may finish after the deadline's first cancellation attempt.
    if (signal.aborted && receipt.accepted) cancel(controller, sessionId)
    if (!receipt.accepted) throw new Error('DSH rejected the prompt')
  }
  while (true) {
    signal.throwIfAborted()
    const remaining = Math.max(1, Math.ceil(timeoutMs - (performance.now() - start)))
    const waited = await controller.wait({ sessionId, afterSeq, timeoutMs: remaining, maxMessages: 1 }, signal)
    if (waited.reason !== 'idle') throw new Error(`DSH wait: ${waited.reason}`)
    const events = await readEvents(controller, sessionId, afterSeq, waited.state.cursor, signal)
    const result = completedTurn(events, prompt, requestId)
    if (!result) {
      await sleep(50, undefined, { signal })
      continue
    }
    const { step, ...turn } = result
    if (desktop) {
      signal.throwIfAborted()
      turn.visibleText = await desktop.read({ sessionId, turn: turn.turn, step, answer: turn.answer, signal })
      if (typeof turn.visibleText !== 'string' || !turn.visibleText.trim()) {
        throw new Error('Empty DSH Desktop answer')
      }
    }
    return { ...turn, durationMs: Math.round(performance.now() - start) }
  }
}

/** One new Session per case. Only turns within that case share an Agent. */
export async function runSession(controller, { cwd, workspaceId, agentPreset, prompts, timeoutMs = 120_000, signal, desktop }) {
  const turns = []
  let sessionId
  try {
    if (!Array.isArray(prompts) || !prompts.length || prompts.some(p => typeof p !== 'string' || !p.trim())) {
      throw new Error('prompts must be a nonempty array of nonblank strings')
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
      throw new Error('Invalid timeoutMs')
    }
    const location = workspaceId === undefined ? { cwd } : { workspaceId }
    const created = await bounded(signal, timeoutMs, () => controller.create({ ...location, agentPreset }))
    sessionId = created.sessionId
    if (!sessionId || (agentPreset !== undefined && created.agentPreset !== agentPreset)) {
      throw new Error('DSH session creation or preset mismatch')
    }
    for (const prompt of prompts) {
      turns.push(await bounded(signal, timeoutMs, turnSignal =>
        runTurn(controller, sessionId, prompt, desktop, timeoutMs, turnSignal)))
    }
    return { sessionId, agentPreset: created.agentPreset, turns }
  } catch (cause) {
    if (sessionId) cancel(controller, sessionId)
    const error = new Error(cause instanceof Error ? cause.message : String(cause), { cause })
    error.sessionId = sessionId
    error.turns = turns
    throw error
  }
}
