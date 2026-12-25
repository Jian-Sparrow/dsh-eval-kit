const APP = 'dsh-app://app/'
const TIMEOUT = 15_000

// Playwright's CDP and page.evaluate calls do not accept an AbortSignal.
// The caller also checks this signal before each individual input gesture.
async function bounded(signal, task) {
  signal.throwIfAborted()
  let stop
  const stopped = new Promise((_, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([task(), stopped])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

function deadline(...signals) {
  return AbortSignal.any([...signals.filter(Boolean), AbortSignal.timeout(TIMEOUT)])
}

// DSH 0.3.0-rc.3 exposes one main conversation and possibly embedded ones.
function mainConversation(sessionId) {
  if (typeof sessionId !== 'string' || !/^[\w.:-]+$/.test(sessionId)) throw new Error('无效的桌面评测会话 ID')
  return `[data-conversation-variant="main"][data-conversation-session="${sessionId}"]`
}

function checkComposer(input, { instanceId, sessionId, expected }) {
  const bridge = window.__dshEval
  if (!location.href.startsWith('dsh-app://app/') || bridge?.instanceId !== instanceId || bridge.current() !== sessionId) {
    throw new Error('桌面实例或当前会话已切换，停止发送')
  }
  if (input !== document.activeElement || input.hasAttribute('data-composer-composing')) {
    throw new Error('输入框焦点或输入法状态变化，停止发送')
  }
  if (expected === undefined) {
    // DSH only renders this placeholder for drafts with no text, attachments or command.
    if (input.textContent !== '' || !input.closest('[data-input-scroll]')?.querySelector('[data-composer-placeholder]')) {
      throw new Error('输入框已有草稿或附件，停止发送')
    }
  } else if (input.innerText !== expected && input.textContent !== expected) {
    throw new Error('输入框内容与用例不一致，停止发送')
  }
}

// Read only settled Markdown for the final assistant step. Never substitute the
// Host's answer for a missing DOM result or include the reasoning disclosure.
function visibleAnswer({ instanceId, sessionId, selector }) {
  const bridge = window.__dshEval
  if (!location.href.startsWith('dsh-app://app/') || bridge?.instanceId !== instanceId || bridge.current() !== sessionId) {
    throw new Error('桌面实例或当前会话已切换，无法核对回答')
  }
  const row = Array.from(document.querySelectorAll(selector)).at(-1)
  if (!row || row.querySelector('[data-streaming="true"]')) return false
  return Array.from(row.querySelectorAll('[data-text-interaction-source]'))
    .filter(node => !node.closest('[data-variant="think"]') && node.checkVisibility({ visibilityProperty: true }))
    .map(node => node.innerText).join('\n').trim()
}

export async function connectDesktop({ port, instanceId, signal }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('请明确指定本机桌面调试端口')
  if (typeof instanceId !== 'string' || !instanceId.trim()) throw new Error('缺少桌面评测实例 ID')
  const connecting = deadline(signal)
  const { chromium } = await bounded(connecting, () => import('playwright-core'))
  const connection = chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true, timeout: TIMEOUT })
  const lifetime = new AbortController()
  const close = async () => {
    if (lifetime.signal.aborted) return
    lifetime.abort()
    // connectOverCDP owns only the transport. Never call page.close or context.close.
    await connection.then(browser => browser.close(), () => {})
  }
  let page
  try {
    const browser = await bounded(connecting, () => connection)
    const matches = []
    for (const candidate of browser.contexts().flatMap(context => context.pages())) {
      if (!candidate.url().startsWith(APP)) continue
      const id = await bounded(connecting, () => candidate.evaluate(() => window.__dshEval?.instanceId))
      if (id === instanceId) matches.push(candidate)
    }
    if (matches.length !== 1) throw new Error('未找到唯一匹配的 DSH 桌面评测窗口，请检查调试端口和实例')
    page = matches[0]
  } catch (error) {
    void close().catch(() => {})
    throw error
  }

  return {
    close,
    async send({ sessionId, prompt, signal: request }) {
      if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('桌面评测问题不能为空')
      const target = { instanceId, sessionId }
      const input = page.locator(`${mainConversation(sessionId)} [data-composer-input][contenteditable="true"]:visible`)
      const active = deadline(signal, lifetime.signal, request)
      await bounded(active, async () => {
        await page.evaluate(({ instanceId, sessionId }) => {
          if (!location.href.startsWith('dsh-app://app/') || window.__dshEval?.instanceId !== instanceId) {
            throw new Error('桌面评测实例已切换')
          }
          return window.__dshEval.open(sessionId)
        }, target)
        await input.waitFor({ state: 'visible', timeout: TIMEOUT })
        active.throwIfAborted()
        await input.click({ timeout: 2_000 })
        await input.evaluate(checkComposer, target, { timeout: 2_000 })
        active.throwIfAborted()
        const text = prompt.replace(/\r\n?/g, '\n')
        await page.keyboard.insertText(text)
        await input.evaluate(checkComposer, { ...target, expected: text }, { timeout: 2_000 })
        active.throwIfAborted()
        await page.keyboard.press('Enter')
      })
    },
    async read({ sessionId, turn, step, signal: request }) {
      if (!Number.isSafeInteger(turn) || turn < 1 || (step !== undefined && (!Number.isSafeInteger(step) || step < 0))) {
        throw new Error('无效的桌面回答轮次或步骤')
      }
      const kind = 'assistant-step'
      // conversationContextKey(kind, `${turn}:${step}`) in DSH ui-conversation.
      const key = step === undefined ? '' : `[data-chat-anchor-key="${kind.length}:${kind}${turn}:${step}"]`
      const selector = `${mainConversation(sessionId)} [data-chat-flow-kind="${kind}"][data-chat-turn="${turn}"]:not([data-chat-group-part="reasoning"])${key}`
      return bounded(deadline(signal, lifetime.signal, request), async () => {
        const handle = await page.waitForFunction(visibleAnswer, { instanceId, sessionId, selector }, { polling: 100, timeout: TIMEOUT })
        try {
          return await handle.jsonValue()
        } finally {
          await handle.dispose()
        }
      })
    },
  }
}
