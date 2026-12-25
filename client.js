window.__ModuleLoader__.load({
  id: 'dsh-eval-kit',
  factory(require) {
    const { createElement: h, useEffect, useState, useRef } = require('react')
    const panel = 'eval-kit'
    const pretty = data => JSON.stringify(data, null, 2)
    const pct = value => value == null ? '—' : (value * 100).toFixed(1) + '%'
    const labels = { pass: '通过', fail: '未通过', error: '运行错误', cancelled: '已停止' }
    const address = row => row.label + ' · ' + row.name + ' · ' + new Date(row.started).toLocaleString()
    const css = `
      .ev-page {height:100%;width:100%;overflow:auto;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-size:14px;line-height:1.6;--ev-line:var(--dsw-alias-border-l1);--ev-dim:var(--dsw-alias-label-secondary);--ev-bg:var(--dsw-alias-bg-layer-1);--ev-blue:var(--dsw-alias-brand-primary,#3367d6)}
      .ev-page * {box-sizing:border-box}
      .ev-frame {max-width:1040px;margin:auto;padding:calc(26px + var(--dsh-frame-top-clearance,0px)) clamp(18px,4vw,48px) 56px}
      .ev-page h1,.ev-page h2,.ev-page p {margin:0}
      .ev-page h1 {font-size:21px;font-weight:600}
      .ev-page h2 {font-size:16px;font-weight:600}
      .ev-page .ev-row {display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:space-between}
      .ev-page button,.ev-page input,.ev-page select,.ev-page textarea {font:inherit;color:inherit;max-width:100%;padding:7px 12px;border-radius:8px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2)}
      .ev-page select,.ev-page input {width:100%;height:38px}
      .ev-page button,.ev-page summary,.ev-page select {cursor:pointer}
      .ev-page button:hover {background:var(--ev-bg)}
      .ev-page button:disabled {opacity:.55;cursor:default}
      .ev-page button.ev-go {background:var(--ev-blue);color:white;border-color:transparent;min-width:112px}
      .ev-page button.ev-go:hover {filter:brightness(1.07)}
      .ev-page .ev-config {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(195px,100%),1fr));gap:16px;margin:24px 0 20px}
      .ev-config label {min-width:0}
      .ev-config span,.ev-page small {display:block;font-size:13px;color:var(--ev-dim);margin-bottom:5px}
      .ev-page textarea,.ev-page pre {font:13px/1.62 ui-monospace,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2;user-select:text}
      .ev-page textarea {display:block;width:100%;background:var(--ev-bg);resize:vertical;min-height:120px;height:clamp(180px,29vh,340px);padding:14px 16px;margin:10px 0}
      .ev-page pre {background:var(--ev-bg);padding:12px;border-radius:8px;max-height:300px;overflow:auto;margin:5px 0 14px}
      .ev-page section {border-top:1px solid var(--ev-line);margin-top:24px;padding-top:20px}
      .ev-page .ev-metrics {display:flex;flex-wrap:wrap;gap:20px 38px;margin:20px 0}
      .ev-metrics b {display:block;font-weight:550;font-size:22px;font-variant-numeric:tabular-nums}
      .ev-page details {border-top:1px solid var(--ev-line);padding:12px 2px}
      .ev-page summary {overflow-wrap:anywhere}
      .ev-page summary span {float:right;color:var(--ev-dim)}
      .ev-page .ev-pass {color:light-dark(#087551,#54ca9a)}
      .ev-page .ev-err {color:light-dark(#b4342c,#fa8f80);overflow-wrap:anywhere}
      .ev-page .ev-link {background:none;border:none;color:var(--ev-blue);padding:2px 0}
      .ev-page progress {width:100%;height:6px;accent-color:var(--ev-blue)}
    `
    async function api(path, body) {
      const result = await fetch('api/eval/' + path, body === undefined ? { cache: 'no-store' } : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      if (!result.headers.get('content-type')?.includes('application/json')) throw Error('评测接口 HTTP ' + result.status)
      const data = await result.json()
      if (!result.ok) throw Error(data.error || '请求失败')
      return data
    }
    function download(report) {
      const url = URL.createObjectURL(new Blob([pretty(report)], { type: 'application/json' }))
      const link = document.createElement('a')
      link.download = 'eval-' + report.id + '.json'
      link.href = url
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
    }
    function Icon({ size }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('rect', { x: 3, y: 3, width: 18, height: 18, rx: 5 }), h('path', { d: 'M7 12l3 3 7-7M14 16h3' }))
    }
    const option = (value, label) => h('option', { key: value, value }, label)
    const field = (title, control) => h('label', null, h('span', null, title), control)
    const metric = (name, number) => h('div', null, h('small', null, name), h('b', null, number ?? '—'))
    function Report({ report, open }) {
      const { summary: s, comparison: diff } = report
      const prompts = new Map(report.suite.cases.map(c => [c.id, c.prompts]))
      const change = entry => entry.id + ' (' + entry.before + ' → ' + entry.after + '/' + entry.trials + ')'
      return h('div', null,
        h('div', { className: 'ev-row' },
          h('h2', null, report.label, ' · ', report.mode === 'agent' ? 'Agent 集成' : 'Desktop E2E', ' · ',
            h('span', { className: report.gate === 'pass' ? 'ev-pass' : 'ev-err' }, labels[report.status] || labels[report.gate])),
          h('button', { onClick: () => download(report) }, '导出 JSON')),
        report.message && h('p', { className: 'ev-err' }, report.message),
        h('div', { className: 'ev-metrics' },
          metric('通过率', pct(s.passRate)), metric('通过 / 已执行', s.pass + ' / ' + s.total),
          metric('未通过', s.fail), metric('执行错误', s.error), metric('P95 用时', s.p95Ms == null ? '—' : (s.p95Ms / 1000).toFixed(2) + ' s'),
          metric('Agent Token', s.tokens?.toLocaleString())),
        diff && h('div', { style: { marginBottom: 16 } },
          h('p', null, '相比 ', diff.label, '，通过率变化 ', (diff.passRateDelta * 100).toFixed(1), ' 个百分点'),
          diff.regressions.length > 0 && h('p', { className: 'ev-err' }, '退化　', diff.regressions.map(change).join('、')),
          diff.improvements.length > 0 && h('p', { className: 'ev-pass' }, '改善　', diff.improvements.map(change).join('、'))),
        report.results.map(r => h('details', { key: r.id + ':' + r.trial },
          h('summary', null, h('span', { className: r.status === 'pass' ? 'ev-pass' : 'ev-err' }, labels[r.status]),
            r.id, '　#', r.trial, r.durationMs == null ? '' : '　' + r.durationMs + ' ms'),
          r.failures.map((reason, i) => h('p', { key: i, className: 'ev-err' }, reason)),
          r.judgment && h('p', null, '语义评分 ', r.judgment.score, ' / 100　', r.judgment.reason),
          r.turns.map((turn, i) => h('div', { key: i },
            h('small', { style: { marginTop: 12 } }, '第 ', i + 1, ' 轮　', prompts.get(r.id)?.[i]),
            h('pre', null, turn.answer), turn.visibleText !== undefined && h('div', null, h('small', null, '桌面显示'), h('pre', null, turn.visibleText)),
            h('small', null, turn.routes?.map(r => r.model).join(' → '), '　', turn.tokens ?? '—', ' Token　',
              turn.tools.map(t => t.name + (t.ok ? ' ✓' : ' ×')).join('　')))),
          r.sessionId && h('button', { className: 'ev-link', onClick: () => open(r.sessionId) }, '查看 DSH 会话'))))
    }

    return {
      inject: ['slots', 'uiWorkspace', 'uiSession', 'sessions'],
      apply(ctx) {
        const open = async id => {
          await ctx.sessions.refresh()
          ctx.uiWorkspace.openSession(id)
        }
        const bridge = { open, current: () => ctx.uiSession.adapter.current.getSnapshot().key }
        let draft = '', label = '', mode = 'agent', baseline = ''
        function Page() {
          const [text, setText] = useState(draft)
          const [version, setVersion] = useState(label)
          const [runner, setRunner] = useState(mode)
          const [base, setBase] = useState(baseline)
          const [state, setState] = useState(null)
          const [history, setHistory] = useState([])
          const [report, setReport] = useState(null)
          const [error, setError] = useState('')
          const [connectionError, setConnectionError] = useState('')
          const [busy, setBusy] = useState(false)
          const last = useRef(undefined)
          const active = state?.active
          const updateText = value => setText(draft = value)
          async function refresh() {
            const data = await api('status?brief')
            setConnectionError('')
            if (location.protocol === 'dsh-app:' && data.desktopEnabled) {
              bridge.instanceId = data.instanceId
              window.__dshEval = bridge
            }
            setState(data)
            if (last.current !== data.latest?.id) {
              const rows = await api('history')
              const entry = await api('report?id=' + data.latest.id)
              setHistory(rows)
              setReport(entry)
              last.current = data.latest.id
            }
          }
          const showError = e => setError(String(e.message ?? e))
          useEffect(() => {
            if (!draft) api('sample').then(s => { if (!draft) updateText(pretty(s)) }).catch(showError)
            refresh().catch(e => setConnectionError(e.message))
          }, [])
          useEffect(() => {
            if (!active && !connectionError) return
            const timer = setTimeout(() => refresh().catch(e => setConnectionError(e.message)), connectionError ? 3500 : 1000)
            return () => clearTimeout(timer)
          }, [state, connectionError])
          async function submit() {
            setError('')
            setBusy(true)
            try {
              if (active) await api('cancel', { id: active.id })
              else await api('run', { label: version, mode: runner, suite: JSON.parse(text), baselineId: base || undefined })
              await refresh()
            } catch (e) { showError(e) }
            finally { setBusy(false) }
          }
          const choose = (value, onChange, children) => h('select', {
            value, disabled: !!active, onChange: e => onChange(e.target.value)
          }, children)
          return h('div', { className: 'ev-page' }, h('style', null, css),
            h('div', { className: 'ev-frame' },
              h('div', { className: 'ev-row' }, h('h1', null, '评测中心'),
                h('button', { className: 'ev-go', onClick: submit, disabled: busy || !state || (!active && (!version.trim() || !text.trim())) },
                  active ? '停止评测' : '运行评测')),
              h('div', { className: 'ev-config' },
                field('执行方式', choose(runner, v => { setRunner(mode = v); setBase(baseline = '') }, [
                  option('agent', 'Agent 集成'), h('option', { key: 'desktop', value: 'desktop', disabled: !bridge.instanceId }, 'Desktop E2E')])),
                field('版本标记', h('input', { value: version, placeholder: '如 v1.2.0 或提交号', disabled: !!active, onChange: e => setVersion(label = e.target.value) })),
                field('对比基线', choose(base, v => setBase(baseline = v), [option('', '单独运行'),
                  ...history.filter(r => r.mode === runner && r.status === 'completed' && !r.summary.error).map(r => option(r.id, address(r)))]))),
              h('div', { className: 'ev-row' }, h('h2', null, '用例集'),
                h('button', { className: 'ev-link', disabled: !!active, onClick: () => {
                  try { updateText(pretty(JSON.parse(text))); setError('') } catch (e) { showError(e) }
                } }, '格式化 JSON')),
              h('textarea', { value: text, spellCheck: false, 'aria-label': '用例集 JSON', disabled: !!active, onChange: e => updateText(e.target.value) }),
              h('small', null, runner === 'desktop' ? '运行会切换到测试会话并操作输入框。请勿干预，完成后回到评测中心查看结果。'
                : '使用当前配置的模型、工具和权限，每个样本新建会话和临时工作目录。运行可能产生模型费用。'),
              text.includes('"rubric"') && h('small', null, '语义评分会将对话正文发送给用例集指定的 DSH 评审模型，可能产生额外费用。'),
              !bridge.instanceId && h('small', null, 'Desktop E2E 需在隔离桌面实例中启用 DSH_EVAL_CDP_PORT。'),
              active && h('section', null, h('p', null, active.label, '　', active.done, ' / ', active.planned, '　', active.current?.id),
                h('progress', { value: active.done, max: active.planned })),
              error && h('p', { className: 'ev-err', role: 'alert' }, error),
              connectionError && h('p', { className: 'ev-err', role: 'alert' }, connectionError, '　',
                h('button', { onClick: () => refresh().catch(e => setConnectionError(e.message)) }, '刷新状态')),
              report && h('section', null,
                h('div', { className: 'ev-row', style: { marginBottom: 18 } },
                  h('div', { style: { maxWidth: '100%', flex: '1 1 280px' } },
                    choose(report.id, id => api('report?id=' + id).then(setReport).catch(showError), history.map(r => option(r.id, address(r))))),
                  h('button', { disabled: !!active, onClick: () => { updateText(pretty(report.suite)); setBase(baseline = ''); setRunner(mode = report.mode) } }, '使用这组用例')),
                h(Report, { report, open }))))
        }
        ctx.effect(() => () => { if (window.__dshEval === bridge) delete window.__dshEval })
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel }, Page))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: panel, order: 30, label: () => '评测中心'
        }, Icon))
      }
    }
  }
})
