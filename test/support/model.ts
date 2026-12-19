import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { AppOptions, Profile, Session } from '../../src/sdk/index.ts'
import type { Packet } from './completions.ts'

const secret = process.env.TREES_API_KEY
delete process.env.TREES_API_KEY
export function localProfile() {
  const { TREES_BASE_URL: base, TREES_MODEL: model } = process.env
  const keyless = process.env.TREES_LOCAL_NO_KEY === '1'
  if (!base || !model || keyless === Boolean(secret))
    throw Error(
      '请指定 TREES_BASE_URL 和 TREES_MODEL，并在 TREES_API_KEY 和 TREES_LOCAL_NO_KEY=1 中选择一种',
    )
  const address = new URL(base)
  if (
    !['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname) ||
    address.search ||
    address.hash ||
    address.username ||
    address.password
  )
    throw Error('合成验证只访问显式选择的本机服务')
  if (address.pathname === '/') address.pathname = '/v1'
  const baseUrl = address.href.replace(/\/+$/, '')
  return {
    id: 'local',
    apiKey: keyless ? undefined : secret,
    keyless: keyless ? true : undefined,
    provider: '合成验证',
    baseUrl,
    model,
    contextWindow: Number(process.env.TREES_CONTEXT_WINDOW) || undefined,
    maxTokens: 2048,
  } satisfies Profile
}
export function live(t: TestContext, maximum: number) {
  const profile = localProfile()
  const { model, baseUrl, apiKey } = profile
  const home = mkdtempSync(join(tmpdir(), 'trees-real-'))
  const packets: Packet[] = []
  const start = Date.now()
  type Usage = {
    prompt_tokens: number
    completion_tokens: number
    prompt_tokens_details?: { cached_tokens?: number }
    prompt_cache_hit_tokens?: number
  }
  const counts: Usage[] = []
  const status: number[] = []
  const transport: typeof fetch = async (url, init) => {
    if (
      packets.length >= maximum ||
      String(url) !== baseUrl + '/chat/completions' ||
      init?.redirect !== 'error'
    )
      throw Error('验证范围外的调用')
    const body = JSON.parse(String(init.body))
    assert.equal(body.model, model)
    if (apiKey) assert.ok(!JSON.stringify(body).includes(apiKey))
    else assert.equal(new Headers(init.headers).has('authorization'), false)
    const index = packets.push(body)
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.any([AbortSignal.timeout(90000), ...(init.signal ? [init.signal] : [])]),
    })
    status.push(response.status)
    t.diagnostic(
      '请求 ' +
        index +
        ' · ' +
        (body.tools?.length ? '分支任务' : '独立取材') +
        ' · HTTP ' +
        response.status,
    )
    if (!response.ok || !response.body) return response
    let pending = ''
    const decoder = new TextDecoder()
    const output = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n')
          pending = lines.pop() ?? ''
          for (const line of lines)
            if (line.startsWith('data:') && line.includes('"usage"')) {
              try {
                const u = JSON.parse(line.slice(5)).usage
                if (u && Number.isFinite(u.prompt_tokens) && Number.isFinite(u.completion_tokens))
                  counts[index - 1] = u
              } catch {}
            }
          controller.enqueue(chunk)
        },
      }),
    )
    return new Response(output, { status: response.status, headers: response.headers })
  }
  const options: AppOptions = {
    home,
    workspace: join(home, 'sample'),
    trusted: true,
    connections: [profile],
    fetch: transport,
    maxCalls: maximum,
    allowEffect: () => false,
  }
  mkdirSync(options.workspace)
  const summary = () => {
    const usage = counts.filter(Boolean)
    const complete = usage.length === packets.length && usage.length > 0
    const cached = usage.map((x) => x.prompt_tokens_details?.cached_tokens ?? x.prompt_cache_hit_tokens)
    const count = (values: number[]) => values.reduce((a, b) => a + b, 0)
    return {
      model,
      requests: packets.length,
      http: status,
      independent: packets.filter((p) => !p.tools?.length).length,
      elapsedMs: Date.now() - start,
      reported: usage.length,
      input: complete ? count(usage.map((x) => x.prompt_tokens)) : null,
      peak: complete ? Math.max(...usage.map((x) => x.prompt_tokens)) : null,
      output: complete ? count(usage.map((x) => x.completion_tokens)) : null,
      cached: complete && cached.every((x) => x !== undefined) ? count(cached) : null,
    }
  }
  t.after(() => {
    t.diagnostic(JSON.stringify(summary()))
    rmSync(home, { recursive: true, force: true })
  })
  return { profile, options, packets, summary }
}

export async function inspect(t: TestContext, session: Session, branch: string) {
  const rows = await session.history({ current: branch })
  const b = (await session.snapshot()).branches.find((x) => x.id === branch)
  assert.ok(b)
  const calls = rows.filter((r) => r.branch === branch).flatMap((r) => r.calls ?? [])
  assert.ok(!secret || !JSON.stringify(rows).includes(secret))
  for (const c of calls.filter((c) => c.state === 'error').slice(-3))
    t.diagnostic(c.name + ' ' + JSON.stringify(c.args).slice(0, 150) + ' → ' + c.text?.slice(0, 135))
  t.diagnostic(
    b.name +
      ' · ' +
      (b.stopped ?? b.state) +
      ' · ' +
      calls.map((c) => c.name + '/' + c.state).join(' ') +
      ' · ' +
      (rows.at(-1)?.text ?? '').slice(0, 145),
  )
  return { b, rows, calls, answer: rows.at(-1)?.text ?? '' }
}
