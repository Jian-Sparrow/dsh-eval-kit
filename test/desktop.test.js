import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { chromium } from 'playwright-core'
import { connectDesktop } from '../src/desktop.js'

const options = { instanceId: 'instance-test', port: 49812 }
const message = { sessionId: 'case-1', prompt: '一条测试问题' }

// Run the actual callbacks sent to the renderer against a small isolated DOM.
function renderer(instanceId = options.instanceId) {
  const state = { history: [], current: null, placeholder: true, text: '' }
  const bridge = {
    instanceId,
    current: () => state.current,
    open: id => { state.history.push(['open', id]); state.current = id },
  }
  const editor = {
    hasAttribute: () => false,
    get textContent() { return state.text },
    closest: () => ({ querySelector: () => state.placeholder }),
  }
  const document = {
    querySelectorAll: selector => {
      state.resultSelector = selector
      return [{
        querySelector: () => state.streaming,
        querySelectorAll: () => [
          { innerText: '推理', closest: () => true },
          { innerText: '隐藏', closest: () => null, checkVisibility: () => false },
          { innerText: '实际界面正文', closest: () => null, checkVisibility: () => true },
        ],
      }]
    },
  }
  const location = { href: 'dsh-app://app/' }
  const evaluate = (fn, ...args) => runInNewContext(`(${fn})(...args)`, {
    document, location, window: { __dshEval: bridge }, args,
  })
  const page = {
    url: () => location.href, evaluate,
    locator: selector => ({
      waitFor: async () => { state.inputSelector = selector },
      click: async () => { document.activeElement = editor },
      evaluate: async (fn, args) => evaluate(fn, editor, args),
    }),
    keyboard: {
      insertText: async text => {
        state.history.push(['insert', text])
        state.text = text
        state.afterInsert?.()
      },
      press: async key => { state.history.push(['press', key]) },
    },
    waitForFunction: async (fn, args) => {
      const value = evaluate(fn, args)
      if (!value) throw Error('未显示正文')
      return { jsonValue: async () => value, dispose: () => { state.disposed = true } }
    },
  }
  return { page, state, bridge, location }
}

function attach(t, ...pages) {
  const transport = { closes: 0 }
  t.mock.method(chromium, 'connectOverCDP', async (url, config) => {
    assert.equal(url, 'http://127.0.0.1:49812')
    assert.equal(config.noDefaults, true)
    return { contexts: () => [{ pages: () => pages }], close: async () => { transport.closes++ } }
  })
  return transport
}

test('desktop selects the verified instance and reads settled text for the exact final step', async t => {
  const other = renderer('other')
  const { page, state } = renderer()
  const transport = attach(t, { url: () => 'https://example.org/' }, other.page, page)
  const desktop = await connectDesktop(options)
  await desktop.send(message)
  assert.deepEqual(other.state.history, [])
  assert.deepEqual(state.history, [['open', 'case-1'], ['insert', message.prompt], ['press', 'Enter']])
  assert.match(state.inputSelector, /data-conversation-session="case-1".*data-composer-input.*contenteditable="true"/)
  const result = { sessionId: 'case-1', turn: 2, step: 3, answer: '原始模型输出' }
  state.streaming = true
  await assert.rejects(desktop.read(result), /未显示正文/)
  state.streaming = false
  assert.equal(await desktop.read(result), '实际界面正文')
  assert.match(state.resultSelector, /data-chat-turn="2".*data-chat-anchor-key="14:assistant-step2:3"/)
  assert.equal(state.disposed, true)
  await desktop.close()
  await desktop.close()
  assert.equal(transport.closes, 1)
  await assert.rejects(desktop.send(message), { name: 'AbortError' })
})

test('desktop requires an explicit loopback port and exactly one matching app window', async t => {
  const { page, state } = renderer()
  const transport = attach(t, page, page)
  for (const port of [undefined, 0, 65536, '1234', 1.5]) {
    await assert.rejects(connectDesktop({ ...options, port }), /端口/)
  }
  await assert.rejects(connectDesktop({ ...options, instanceId: 'unrelated' }), /唯一匹配/)
  await assert.rejects(connectDesktop(options), /唯一匹配/)
  assert.deepEqual(state.history, [])
  assert.equal(transport.closes, 2)
})

test('desktop refuses a pending draft, attachments, lost identity or a session switch', async t => {
  const { page, state, bridge } = renderer()
  attach(t, page)
  const desktop = await connectDesktop(options)
  state.text = '未发送的文字'
  await assert.rejects(desktop.send(message), /草稿/)
  assert.equal(state.text, '未发送的文字')
  state.text = ''
  state.placeholder = false
  await assert.rejects(desktop.send(message), /附件/)
  state.placeholder = true
  state.afterInsert = () => { state.current = 'other' }
  await assert.rejects(desktop.send(message), /会话已切换/)
  assert.equal(state.history.some(([action]) => action === 'press'), false)
  await assert.rejects(desktop.read({ sessionId: 'case-1', turn: 1 }), /会话已切换/)
  bridge.instanceId = 'new-instance'
  await assert.rejects(desktop.send(message), /实例已切换/)
  await desktop.close()
})

test('cancellation stops submission even after the editor received the prompt', async t => {
  const { page, state } = renderer()
  attach(t, page)
  const desktop = await connectDesktop(options)
  const controller = new AbortController()
  state.afterInsert = () => controller.abort()
  await assert.rejects(desktop.send({ ...message, signal: controller.signal }), { name: 'AbortError' })
  assert.deepEqual(state.history, [['open', 'case-1'], ['insert', message.prompt]])
  await desktop.close()
})
