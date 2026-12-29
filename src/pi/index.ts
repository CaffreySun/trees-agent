import { type AgentTool, runAgentLoopContinue } from '@earendil-works/pi-agent-core'
import { type Message, normalizeContext } from '@earendil-works/pi-ai'
import type { Thinking } from '../core/index.ts'
import { type Material, type Projection, TreesError, type Turn, treeTools } from '../core/index.ts'
import { translate } from '../i18n/index.ts'
import type { Locale } from '../i18n/types.ts'
import type { Connection } from '../policy/connections.ts'
import { loopback } from '../policy/local-models.ts'
import type { RetrySettings } from '../policy/retry.ts'
import { continuation } from './continuation.ts'
import { limiter } from './limits.ts'
import { requestURL, resolveModel, stream } from './providers.ts'
import { type ResponseLimits, responseGuard } from './response.ts'
import { attempts } from './retry.ts'
import { type AttachmentReader, materialMessages, transcript } from './transcript.ts'

export type { Connection } from '../policy/connections.ts'
export type PiTool = AgentTool & {
  pluginId?: string
  /** The tool calls Turn.checkTool itself after its own permission checks. */
  deferredCheck?: boolean
}
export interface PiOptions {
  retry?: () => RetrySettings
  parallelism?: number
  responseLimits?: ResponseLimits
  connection(model: string): Connection
  instructions?(io: Pick<Turn, 'branch' | 'model' | 'records'>): string
  toolSchemas?: { name: string; description: string; parameters: object }[]
  tools?(io: Turn): PiTool[]
  fetch?: typeof fetch
  attachment?: AttachmentReader
  /** Interface language for progress text saved on a running response. */
  locale?: () => Locale
}
function connect(options: PiOptions, id: string, thinking?: Thinking, estimate = false) {
  const c = options.connection(id)
  if (c.keyless && (c.apiKey || c.preset || !loopback(new URL(c.baseUrl))))
    throw new TreesError('invalid_keyless')
  if (!estimate && !c.apiKey && !c.keyless) throw new TreesError('no_credentials')
  const { model, reasoning, recommended } = resolveModel(c, thinking)
  const retries = attempts(estimate ? undefined : options.retry?.())
  let transport = responseGuard(options.fetch ?? fetch, options.responseLimits)
  let changed = false
  let sent = false
  const request: typeof fetch = async (url, init) => {
    if (sent || init?.method !== 'POST' || String(url) !== requestURL(model))
      throw new TreesError('unexpected_request')
    sent = true
    const live = options.connection(id)
    if (
      live.apiKey !== c.apiKey ||
      live.keyless !== c.keyless ||
      live.baseUrl !== c.baseUrl ||
      live.model !== c.model ||
      live.preset !== c.preset ||
      live.reasoning !== c.reasoning ||
      live.maxTokens !== c.maxTokens ||
      live.contextWindow !== c.contextWindow ||
      live.maxBatchBytes !== c.maxBatchBytes
    ) {
      changed = true
      throw new TreesError('settings_changed')
    }
    // Vendor clients can read ambient organization/project and machine metadata.
    // Forward only the negotiated protocol and this connection's credential.
    const source = new Headers(init.headers)
    const headers = new Headers()
    for (const name of ['accept', 'content-type', 'anthropic-version', 'anthropic-beta']) {
      const value = source.get(name)
      if (value) headers.set(name, value)
    }
    if (model.api === 'anthropic-messages') headers.set('x-api-key', c.apiKey)
    else if (model.api === 'google-generative-ai') headers.set('x-goog-api-key', c.apiKey)
    else if (!c.keyless) headers.set('authorization', 'Bearer ' + c.apiKey)
    const response = await transport
      .request(url, {
        method: 'POST',
        body: init.body,
        signal: init.signal,
        headers,
        redirect: 'error',
        credentials: 'omit',
      })
      .catch((error) => {
        retries.offline(error)
        throw error
      })
    retries.response(response)
    return response
  }
  return {
    model,
    level: thinking ?? recommended,
    problem: () => (changed ? 'settings_changed' : transport.problem()),
    published: retries.published,
    run<T>(signal: AbortSignal, send: () => Promise<T>, progress?: Turn['retry']) {
      return retries.run(
        signal,
        () => {
          if (sent) {
            transport = responseGuard(options.fetch ?? fetch, options.responseLimits)
            sent = false
          }
          return send()
        },
        progress,
      )
    },
    settings: {
      // SDK clients require a non-empty value. The transport drops it for local keyless profiles.
      apiKey: c.keyless ? 'trees-local-no-auth' : c.apiKey,
      reasoning,
      env: {},
      fetch: request,
      maxRetries: 0,
      maxTokens: c.maxTokens,
      cacheRetention: 'none' as const,
    },
  }
}
function errorCode(reason: string, detail = '') {
  if (reason === 'length') return 'output_limit'
  if (reason === 'aborted') return 'aborted'
  if (
    /insufficient[ _-](quota|balance|funds|credits)|exceeded your current quota|billing[ _-]hard[ _-]limit|余额不足|额度已用尽/i.test(
      detail,
    )
  )
    return 'provider_quota'
  if (/context.length|context.window|maximum context|too many tokens|prompt is too long/i.test(detail))
    return 'provider_context_limit'
  // Some gateways send an SSE error instead of a length finish_reason when
  // the reasoning budget is exhausted before the first text delta.
  if (
    /length.{0,120}reasoning|reasoning.{0,120}length|finish.reason\W+length|推理.{0,16}长度/i.test(
      detail,
    )
  )
    return 'output_limit'
  if (/\b(401|403)\b|unauthorized/i.test(detail)) return 'unauthorized'
  if (/\b404\b|model.not.found/i.test(detail)) return 'model_unavailable'
  // A gateway can send an error event after successful HTTP headers. Only
  // recognize explicit transient failures, never an arbitrary failed stream.
  if (/invalid[ _-](request|parameter)|bad request|access denied|参数错误/i.test(detail))
    return 'provider_failed'
  if (/\b429\b|rate.limit|too many requests|请求过于频繁/i.test(detail)) return 'rate_limited'
  if (
    /(?:upstream|request|connection|read|gateway)[ _-](?:timeout|timed out)|ETIMEDOUT|(?:请求|上游|网关|连接)超时/i.test(
      detail,
    )
  )
    return 'provider_timeout'
  if (
    /without finish|terminat|stream ended|network_error|ECONNRESET|socket hang up|premature close|unexpected EOF|connection (?:closed|lost|reset)|连接中断/i.test(
      detail,
    )
  )
    return 'incomplete_stream'
  if (
    /overloaded_error|service unavailable|temporarily unavailable|bad gateway|internal server error|server overloaded|(?:服务|系统|服务器)(?:繁忙|过载|暂时不可用)/i.test(
      detail,
    )
  )
    return 'provider_busy'
  return 'provider_failed'
}
export function createPi(options: PiOptions) {
  const replay = continuation()
  const limited = limiter(options.parallelism ?? 4)
  async function independent(
    id: string,
    thinking: Thinking | undefined,
    messages: Message[],
    signal: AbortSignal,
  ) {
    if (signal.aborted) throw new TreesError('aborted')
    const { model, settings, problem, run } = connect(options, id, thinking)
    const context = normalizeContext({ messages })
    return run(signal, async () => {
      const answer = await (
        await limited(signal, () => stream(model, context, { ...settings, signal }))
      ).result()
      if (signal.aborted) throw new TreesError('aborted')
      const issue = problem()
      if (issue) throw new TreesError(issue)
      if (answer.content.some((c) => c.type === 'toolCall')) throw new TreesError('unexpected_tool')
      if (answer.stopReason !== 'stop')
        throw new TreesError(errorCode(answer.stopReason, answer.errorMessage))
      return answer.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('')
    })
  }
  return {
    forgetContinuations: () => replay.clear(),
    modelInfo: (id: string) => {
      const { provider, model } = options.connection(id)
      return { provider, model }
    },
    defaultThinking: (model: string) => resolveModel(options.connection(model)).recommended,
    maxBatchBytes: (model: string) => options.connection(model).maxBatchBytes,
    measure(p: Projection) {
      const { model, settings, level } = connect(options, p.model, p.thinking, true)
      // Local input budget. Provider tokenization is still only estimated.
      const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x), 'utf8')
      const ratio = 2.5
      const messages =
        p.purpose === 'task'
          ? transcript(
              p,
              model,
              options.instructions?.(p) ?? '',
              replay.scopeFor({ ...p, thinking: level }, model, settings.apiKey).previous,
              options.attachment,
            )
          : materialMessages(p as Material)
      const tools = p.purpose === 'task' ? [...treeTools, ...(options.toolSchemas ?? [])] : []
      const fixed = Math.ceil(bytes([messages[0], tools]) / ratio) + 96
      const input = bytes(messages.slice(1))
      const limit = Math.floor((model.contextWindow - model.maxTokens - fixed) * ratio)
      return {
        input: fixed + Math.ceil(input / ratio),
        localBytes: model.contextWindow && limit > 0 ? { input, limit } : undefined,
        fixed,
        window: model.contextWindow || undefined,
        reserve: model.maxTokens,
        exact: false,
      }
    },
    async probe(id: string, thinking: Thinking | undefined, stop: AbortSignal) {
      const { model, settings, problem } = connect(options, id, thinking)
      const signal = AbortSignal.any([stop, AbortSignal.timeout(30000)])
      const context = normalizeContext({
        messages: [{ role: 'user', content: 'Reply only with OK.', timestamp: Date.now() }],
      })
      const maxTokens = Math.min(1024, settings.maxTokens)
      try {
        const response = await limited(signal, () =>
          stream({ ...model, maxTokens }, context, { ...settings, maxTokens, signal }),
        )
        const reply = await response.result()
        if (signal.aborted) throw new TreesError('probe_timeout')
        const issue = problem()
        if (issue) throw new TreesError(issue)
        if (reply.stopReason !== 'stop')
          throw new TreesError(errorCode(reply.stopReason, reply.errorMessage))
        if (!reply.content.some((c) => c.type === 'text' && c.text.trim()))
          throw new TreesError('probe_empty')
        return { ok: true as const }
      } catch (e) {
        if (signal.aborted) throw new TreesError('probe_timeout')
        if (e instanceof TreesError) throw e
        throw new TreesError('provider_failed')
      }
    },
    async generate(material: Material, signal: AbortSignal) {
      return independent(material.model, material.thinking, materialMessages(material), signal)
    },
    async suggest(model: string, thinking: Thinking | undefined, text: string, signal: AbortSignal) {
      if (!text.trim()) throw new TreesError('empty_message')
      const answer = await independent(
        model,
        thinking,
        [{ role: 'user', content: text, timestamp: Date.now() }],
        signal,
      )
      if (!answer.trim()) throw new TreesError('empty_response')
      return answer
    },
    async execute(io: Turn) {
      const { model, settings, problem, run, published } = connect(options, io.model, io.thinking)
      const round = replay.scopeFor(io, model, settings.apiKey)
      const messages = transcript(
        io,
        model,
        options.instructions?.(io) ?? '',
        round.previous,
        options.attachment,
      )
      let textBeforeTools: string | undefined
      let written = '',
        failure: string | undefined
      const started = new Set<string>()
      const completed = new Set<string>()
      const native: PiTool[] = treeTools.map((t) => ({
        ...t,
        deferredCheck: true,
        label: t.name,
        async execute(id: string) {
          const result = await io.invoke(id, t.name === 'compress_context' ? textBeforeTools : undefined)
          completed.add(id)
          if (result.state === 'error') throw new TreesError(result.text)
          return { content: [{ type: 'text' as const, text: result.text }], details: {} }
        },
      }))
      const registered = [...native, ...(options.tools?.(io) ?? [])]
      const tools: AgentTool[] = registered.map(
        (t): AgentTool => ({
          ...t,
          async execute(id, args, signal, progress) {
            io.signal.throwIfAborted()
            if (failure || !(await io.startCall(id, true))) throw new TreesError('inactive_execution')
            started.add(id)
            io.signal.throwIfAborted()
            if (!t.deferredCheck) await io.checkTool?.(id, args as Record<string, unknown>)
            io.signal.throwIfAborted()
            return t.execute(id, args, signal, progress)
          },
        }),
      )
      await run(
        io.signal,
        async () => {
          failure = undefined
          await runAgentLoopContinue(
            { messages: [...messages], tools },
            {
              model,
              convertToLlm: (xs) => xs as Message[],
              toolExecution: 'parallel',
              finishTurn: () => ({ action: 'end' }),
            },
            async (event) => {
              if (io.signal.aborted) return
              if (
                event.type === 'message_update' &&
                event.assistantMessageEvent.type === 'toolcall_start'
              ) {
                published()
                textBeforeTools ??= written
                await io.respond(
                  '',
                  [],
                  translate(options.locale?.() ?? 'zh-CN', 'server.activity.preparingTools'),
                )
              }
              if (event.type === 'tool_execution_update' && started.has(event.toolCallId)) {
                const text = event.partialResult?.content?.[0]?.text
                if (typeof text === 'string') await io.progress(event.toolCallId, text)
              }
              if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
                const delta = event.assistantMessageEvent.delta
                if (delta) {
                  published()
                  written += delta
                  await io.respond(delta)
                }
              }
              if (event.type === 'message_end' && event.message.role === 'assistant') {
                const { stopReason, content, errorMessage } = event.message
                failure = problem()
                if (!failure && !['stop', 'toolUse'].includes(stopReason))
                  failure = errorCode(stopReason, errorMessage)
                const calls = content
                  .filter((x) => x.type === 'toolCall')
                  .map((c) => {
                    const pluginId = registered.find((t) => t.name === c.name)?.pluginId
                    return { id: c.id, name: c.name, args: c.arguments, ...(pluginId && { pluginId }) }
                  })
                const body = content
                  .filter((x) => x.type === 'text')
                  .map((x) => x.text)
                  .join('')
                if (!body.startsWith(written)) throw new TreesError('inconsistent_stream')
                if (calls.length || body.length > written.length) {
                  published()
                  await io.respond(body.slice(written.length), calls)
                }
                if (!failure && calls.length && model.reasoning) round.keep(io.executionId, content)
                else if (!failure) replay.clear(io.branch)
              }
              if (event.type === 'tool_execution_end' && !failure) {
                const id = event.toolCallId
                if (completed.has(id)) return
                const result = event.result as {
                  details?: {
                    truncated?: boolean
                    truncation?: unknown
                    exitCode?: number
                    snapshot?: unknown
                    aborted?: boolean
                  }
                  content: { type: string; text?: string }[]
                }
                const text = result.content
                  .map((b) => (b.type === 'text' ? b.text : '[Non-text content was not saved]'))
                  .join('\n')
                await io.finishCall(id, {
                  text,
                  ...(event.toolName === 'bash' && Number.isSafeInteger(result.details?.exitCode)
                    ? { exitCode: result.details?.exitCode }
                    : {}),
                  truncated: result.details?.truncated || !!result.details?.truncation || undefined,
                  snapshot: result.details?.snapshot,
                  state: result.details?.aborted ? 'aborted' : event.isError ? 'error' : 'done',
                })
              }
            },
            io.signal,
            (_, context) =>
              limited(io.signal, () => stream(model, context, { ...settings, signal: io.signal })),
          )
          if (failure) throw new TreesError(failure)
        },
        io.retry,
      )
    },
  }
}
