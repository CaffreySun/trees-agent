import {
  declarationsEqual,
  type JsonObject,
  type Message,
  normalizeContext,
  validateToolArguments,
} from '@earendil-works/pi-ai'
import { type Material, type Projection, type Thinking, TreesError, type Turn } from '../core/index.ts'
import type { RuntimeTool, ToolDeclaration } from '../core/runtime-tool.ts'
import { declarations, executeTurn } from '../core/turn.ts'
import { translate } from '../i18n/index.ts'
import type { Locale } from '../i18n/types.ts'
import type { Connection } from '../policy/connections.ts'
import { endpointAuth } from '../policy/endpoint-credentials.ts'
import type { RetrySettings } from '../policy/retry.ts'
import { continuation } from './continuation.ts'
import { limiter } from './limits.ts'
import { requestURL, resolveModel, stream } from './providers.ts'
import { type ResponseLimits, responseGuard } from './response.ts'
import { attempts } from './retry.ts'
import { type AttachmentReader, type ChatModel, materialMessages, transcript } from './transcript.ts'

export type { Connection } from '../policy/connections.ts'
export interface PiOptions {
  retry?: () => RetrySettings
  parallelism?: number
  responseLimits?: ResponseLimits
  connection(model: string): Connection
  instructions?(io: Pick<Turn, 'branch' | 'model' | 'records'>): string
  toolSchemas?: ToolDeclaration[]
  tools?(io: Turn): RuntimeTool[]
  fetch?: typeof fetch
  attachment?: AttachmentReader
  /** Interface language for progress text saved on a running response. */
  locale?: () => Locale
}
function connect(options: PiOptions, id: string, thinking?: Thinking, estimate = false) {
  // A host may update its existing connection object while this turn waits.
  const c = { ...options.connection(id) }
  if (c.keyless && (c.apiKey || c.preset)) throw new TreesError('invalid_keyless')
  if (!estimate && !c.apiKey && !c.keyless) throw new TreesError('no_credentials')
  const { model, reasoning, recommended, window } = resolveModel(c, thinking)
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
      live.provider !== c.provider ||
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
    // Credentials placed in the address are sent as Basic auth for every protocol.
    const target = endpointAuth(String(url))
    if (target.authorization) headers.set('authorization', target.authorization)
    const response = await transport
      .request(target.url, {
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
    window,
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
function bindTools(tools: RuntimeTool[], schemas?: ToolDeclaration[]) {
  if (!schemas) return tools
  // A host may expose fewer tools than it has bindings for. Never send or
  // dispatch one outside the list used to estimate this request.
  const bindings = new Map(tools.map((tool) => [tool.name, tool]))
  if (bindings.size !== tools.length) throw new TreesError('duplicate_tool')
  return schemas.map((schema) => {
    const tool = bindings.get(schema.name)
    if (!tool || !declarationsEqual(tool, schema)) throw new TreesError('settings_changed')
    return tool
  })
}

function estimate(
  model: ChatModel,
  messages: Message[],
  tools: ToolDeclaration[],
  window = model.contextWindow || undefined,
) {
  // Local input budget. Provider tokenization is still only estimated.
  const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x), 'utf8')
  const ratio = 2.5
  const fixed = Math.ceil(bytes([messages[0], tools]) / ratio) + 96
  const input = bytes(messages.slice(1))
  const limit = window === undefined ? undefined : Math.floor((window - model.maxTokens - fixed) * ratio)
  return {
    input: fixed + Math.ceil(input / ratio),
    localBytes: window && limit !== undefined && limit > 0 ? { input, limit } : undefined,
    fixed,
    window,
    reserve: model.maxTokens,
    exact: false,
  }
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
      const { model, settings, level, window } = connect(options, p.model, p.thinking, true)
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
      const tools = p.purpose === 'task' ? declarations(options.toolSchemas ?? []) : []
      return estimate(model, messages, tools, window)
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
      const { model, settings, problem, run, published, window } = connect(
        options,
        io.model,
        io.thinking,
      )
      const round = replay.scopeFor(io, model, settings.apiKey)
      const messages = transcript(
        io,
        model,
        options.instructions?.(io) ?? '',
        round.previous,
        options.attachment,
      )
      const initial = messages[0]
      if (initial.role !== 'system') throw new TreesError('invalid_request')
      const schemas = options.toolSchemas
      const bindings = bindTools(options.tools?.(io) ?? [], schemas)
      return executeTurn(io, bindings, {
        validate(tool, { id, name, args }) {
          return validateToolArguments(tool, {
            type: 'toolCall',
            id,
            name,
            arguments: args as JsonObject,
          })
        },
        request(tools, emit) {
          // The SDK exposes live registrations, and direct callers may supply
          // bindings only. Check the final request against the same budget.
          if (
            window !== undefined &&
            estimate(model, messages, tools, window).input > window - model.maxTokens
          )
            throw new TreesError('capacity_exceeded')
          initial.toolsAdded = tools
          const context = normalizeContext({ messages })
          return run(
            io.signal,
            async () => {
              const response = await limited(io.signal, () =>
                stream(model, context, { ...settings, signal: io.signal }),
              )
              for await (const event of response) {
                io.signal.throwIfAborted()
                if (event.type === 'toolcall_start') {
                  published()
                  await emit(
                    '',
                    translate(options.locale?.() ?? 'zh-CN', 'server.activity.preparingTools'),
                  )
                } else if (event.type === 'text_delta' && event.delta) {
                  published()
                  await emit(event.delta)
                }
              }
              const { content, stopReason, errorMessage } = await response.result()
              io.signal.throwIfAborted()
              const failure =
                problem() ??
                (stopReason === 'stop' || stopReason === 'toolUse'
                  ? undefined
                  : errorCode(stopReason, errorMessage))
              const text = content
                .filter((c) => c.type === 'text')
                .map((c) => c.text)
                .join('')
              const calls = content
                .filter((c) => c.type === 'toolCall')
                .map((c) => ({
                  id: c.id,
                  name: c.name,
                  args: c.arguments,
                  malformed: c.argumentsError !== undefined,
                }))
              // Only empty transient failures can be retried. A partial reply
              // must instead reach Core so it can preserve skipped calls.
              if (failure && !text && !calls.length) throw new TreesError(failure)
              if (!failure && calls.length && model.reasoning) round.keep(io.executionId, content)
              else if (!failure) replay.clear(io.branch)
              return { text, calls, failure }
            },
            io.retry,
          )
        },
      })
    },
  }
}
