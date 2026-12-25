import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

function object(value, fields, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(path + ' 需要对象')
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) throw Error(path + ' 未知字段 ' + key)
  }
}

function string(value, field, max = 16000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw Error(field + ' 需要非空字符串，长度上限 ' + max)
  }
}

function strings(value, field, max) {
  if (!Array.isArray(value) || !value.length || value.length > max) {
    throw Error(field + ' 需要 1 至 ' + max + ' 个字符串')
  }
  for (const entry of value) string(entry, field)
}

function integer(value, field, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw Error(field + ' 需要 ' + min + ' 至 ' + max + ' 的整数')
  }
}

const lists = ['contains', 'excludes', 'requireTools', 'forbidTools']
const limits = ['maxDurationMs', 'maxTokens', 'maxToolCalls']
const checks = ['equals', 'jsonEquals', 'rubric', ...lists, ...limits]

export function validateRun(input) {
  object(input, ['mode', 'label', 'suite', 'baselineId'], 'run')
  const { mode, label, suite, baselineId } = input
  if (!['agent', 'desktop'].includes(mode)) throw Error('mode 仅支持 agent 或 desktop')
  string(label, '版本标记', 100)
  if (baselineId !== undefined) string(baselineId, 'baselineId', 64)
  object(suite, ['name', 'cases', 'trials', 'timeoutMs', 'judge'], 'suite')
  string(suite.name, 'suite.name', 100)
  const { cases, trials = 1, timeoutMs = 120000, judge } = suite
  if (judge !== undefined) {
    object(judge, ['provider', 'model', 'minScore'], 'judge')
    string(judge.provider, 'judge.provider', 150)
    string(judge.model, 'judge.model', 200)
    integer(judge.minScore, 'judge.minScore', 1, 100)
  }
  integer(trials, 'trials', 1, 20)
  integer(timeoutMs, 'timeoutMs', 1000, 900000)
  if (!Array.isArray(cases) || !cases.length || cases.length * trials > 500) {
    throw Error('用例不能为空，每次最多执行 500 个样本（含重复）')
  }
  const ids = new Set()
  for (const item of cases) {
    object(item, ['id', 'agentPreset', 'prompts', 'expect'], 'case')
    const { id, agentPreset, prompts, expect } = item
    string(id, 'case.id', 120)
    if (ids.has(id)) throw Error('重复用例 ' + id)
    ids.add(id)
    if (agentPreset !== undefined) string(agentPreset, 'agentPreset', 120)
    strings(prompts, id + '.prompts', 20)
    object(expect, checks, id + '.expect')
    if (!Object.keys(expect).length) throw Error(id + ' 缺少断言')
    if ('rubric' in expect) {
      string(expect.rubric, 'rubric')
      if (!judge) throw Error('使用 rubric 需要在用例集指定 judge')
    }
    if ('equals' in expect) string(expect.equals, 'equals')
    if ('jsonEquals' in expect && 'equals' in expect) throw Error(id + ' 请选择一种相等断言')
    for (const k of lists) if (k in expect) strings(expect[k], k, 100)
    for (const k of limits) if (k in expect) integer(expect[k], k, 0, Number.MAX_SAFE_INTEGER)
  }
  return { mode, label: label.trim(), suite: { name: suite.name, cases, trials, timeoutMs, judge }, baselineId }
}

export function suiteHash(suite) {
  const serialized = JSON.stringify(suite, (_, v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]))
  })
  return createHash('sha256').update(serialized).digest('hex')
}

// Only compare the final answer, but count actions and resources over all turns.
export function grade(turns, expect, mode) {
  const final = turns.at(-1)
  if (!final?.answer?.trim()) throw Error('缺少最终回复')
  const failures = []
  const tools = turns.flatMap(t => t.tools)
  const durationMs = turns.reduce((sum, t) => sum + t.durationMs, 0)
  const tokens = turns.every(t => Number.isFinite(t.tokens)) ? turns.reduce((sum, t) => sum + t.tokens, 0) : null
  function assessText(raw, source) {
    const text = raw.trim()
    if ('equals' in expect && text !== expect.equals) failures.push(source + '与预期文本不一致')
    for (const s of expect.contains ?? []) if (!text.includes(s)) failures.push(source + '缺少「' + s + '」')
    for (const s of expect.excludes ?? []) if (text.includes(s)) failures.push(source + '出现「' + s + '」')
    if ('jsonEquals' in expect) {
      try {
        if (!isDeepStrictEqual(JSON.parse(text), expect.jsonEquals)) failures.push(source + '的 JSON 内容不符')
      } catch { failures.push(source + '不是有效 JSON') }
    }
  }
  assessText(final.answer, '回复')
  if (mode === 'desktop') {
    if (turns.some(t => !t.visibleText?.trim())) throw Error('部分轮次没有可见正文')
    assessText(final.visibleText, '界面')
  }
  for (const name of expect.requireTools ?? []) {
    if (!tools.some(t => t.name === name && t.ok)) failures.push('未成功调用 ' + name)
  }
  for (const name of expect.forbidTools ?? []) {
    if (tools.some(t => t.name === name)) failures.push('调用了禁用工具 ' + name)
  }
  for (const [k, value] of Object.entries({ maxTokens: tokens, maxDurationMs: durationMs, maxToolCalls: tools.length })) {
    if (!(k in expect)) continue
    if (value === null) throw Error(k + ' 缺少计量数据')
    if (value > expect[k]) failures.push(k + ' 超限（' + value + ' > ' + expect[k] + '）')
  }
  return { status: failures.length ? 'fail' : 'pass', failures, durationMs, tokens }
}

export function summarize(results) {
  const count = status => results.filter(r => r.status === status).length
  const pass = count('pass')
  const durations = results.filter(r => r.status !== 'error').map(r => r.durationMs).sort((a, b) => a - b)
  return {
    total: results.length, pass, fail: count('fail'), error: count('error'),
    passRate: results.length ? pass / results.length : null,
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1] ?? null,
    tokens: results.length && results.every(r => Number.isFinite(r.tokens)) ? results.reduce((n, r) => n + r.tokens, 0) : null
  }
}

export function compare(baseline, run) {
  if (baseline.schema !== run.schema || baseline.suiteHash !== run.suiteHash || baseline.mode !== run.mode) {
    throw Error('基线与当前的用例、参数或执行模式不一致')
  }
  for (const r of [baseline, run]) {
    if (r.status !== 'completed' || r.summary.error || r.results.length !== r.planned) {
      throw Error('运行未完成或存在执行错误，无法比较')
    }
  }
  const changes = []
  const ids = new Set(baseline.results.map(r => r.id))
  for (const id of ids) {
    const groups = [baseline, run].map(r => r.results.filter(row => row.id === id))
    if (!groups[0].length || groups[0].length !== groups[1].length) throw Error('样本不完整 ' + id)
    const [before, after] = groups.map(g => g.filter(r => r.status === 'pass').length)
    if (before !== after) changes.push({ id, before, after, trials: groups[0].length })
  }
  return {
    id: baseline.id, label: baseline.label, passRateDelta: run.summary.passRate - baseline.summary.passRate,
    regressions: changes.filter(x => x.after < x.before), improvements: changes.filter(x => x.after > x.before)
  }
}
