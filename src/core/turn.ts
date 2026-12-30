import { requireThat, TreesError } from './ledger.ts'
import type { RuntimeTool, ToolDeclaration, ToolOutput } from './runtime-tool.ts'
import { treeTools } from './schema.ts'
import type { Invocation, Outcome, Turn } from './types.ts'

type ModelCall = Omit<Invocation, 'pluginId'> & { malformed?: boolean }
type Reply = { text: string; calls: ModelCall[]; failure?: string }
interface TurnModel {
  request(
    tools: ToolDeclaration[],
    emit: (text: string, activity?: string) => Promise<void>,
  ): Promise<Reply>
  validate(tool: ToolDeclaration, call: ModelCall): Record<string, unknown>
}

// Only these fields take part in measurement, generation and argument validation.
function declaration({ name, description, parameters }: ToolDeclaration): ToolDeclaration {
  return { name, description, parameters }
}
export function declarations(tools: ToolDeclaration[]) {
  return [...treeTools, ...tools].map(declaration)
}

/** The model may report progress, but only its final message can authorize a batch. */
export async function executeTurn(io: Turn, tools: RuntimeTool[], model: TurnModel) {
  // A later registration with the same name must not replace this turn's binding.
  const bound = tools.map((tool) => ({
    ...tool,
    execute: tool.execute.bind(tool),
    parameters: structuredClone(tool.parameters),
  }))
  const host = new Map(bound.map((tool) => [tool.name, tool]))
  const available = declarations(bound)
  requireThat(new Set(available.map((t) => t.name)).size === available.length, 'duplicate_tool')
  let written = ''
  let textBeforeTools: string | undefined
  io.signal.throwIfAborted()
  const reply = await model.request(available, async (delta, activity) => {
    io.signal.throwIfAborted()
    if (activity) textBeforeTools ??= written
    written += delta
    requireThat(await io.respond(delta, [], activity), 'inactive_execution')
  })
  io.signal.throwIfAborted()
  requireThat(reply.text.startsWith(written), reply.failure ?? 'inconsistent_stream')
  const ids = new Set<string>()
  const calls = reply.calls.map(({ id, name, args }): Invocation => {
    requireThat(typeof id === 'string' && id.trim() && !ids.has(id), 'invalid_call')
    requireThat(typeof name === 'string' && name.trim(), 'invalid_call')
    ids.add(id)
    const pluginId = host.get(name)?.pluginId
    return { id, name, args, ...(pluginId && { pluginId }) }
  })
  // Save a truncated reply's calls as well. The runner marks them skipped on interruption.
  if (calls.length || reply.text.length > written.length)
    requireThat(await io.respond(reply.text.slice(written.length), calls), 'inactive_execution')
  if (reply.failure) throw new TreesError(reply.failure)
  requireThat(calls.length || reply.text, 'empty_response')

  // Sequence only calls sharing a plugin instance. A predecessor completes *after*
  // its result is committed, including failures during argument validation.
  const previous = new Map<string, Promise<void>>()
  await Promise.all(
    calls.map((call, i) => {
      const run = () =>
        dispatch(io, reply.calls[i], host.get(call.name), model.validate, textBeforeTools)
      if (!call.pluginId) return run()
      const next = previous.get(call.pluginId)?.then(run) ?? run()
      previous.set(call.pluginId, next)
      return next
    }),
  )
}

function failure(error: unknown): Outcome {
  if (error instanceof TreesError && error.code.startsWith('storage_')) throw error
  return { state: 'error', text: error instanceof Error ? error.message : String(error) }
}

async function dispatch(
  io: Turn,
  call: ModelCall,
  tool: RuntimeTool | undefined,
  validate: TurnModel['validate'],
  textBeforeTools?: string,
) {
  const { id, name } = call
  io.signal.throwIfAborted()
  if (call.malformed) {
    await io.finishCall(id, { state: 'error', text: 'invalid_arguments' })
    return
  }
  const schema = tool ?? treeTools.find((t) => t.name === name)
  if (!schema) {
    await io.finishCall(id, { state: 'error', text: `Tool ${name} not found` })
    return
  }
  let args: Record<string, unknown>
  try {
    // Preserve field-level schema diagnostics for both native and host tools.
    args = validate(declaration(schema), call)
  } catch (error) {
    await io.finishCall(id, failure(error))
    return
  }
  requireThat(await io.startCall(id, true), 'inactive_execution')
  if (!tool) {
    // Only host tools use coercions. Native tools validate the original saved
    // arguments before checks and commit their own result.
    await io.invoke(id, name === 'compress_context' ? textBeforeTools : undefined)
    return
  }
  let outcome: Outcome
  let progress: Promise<unknown> | undefined
  let progressError: unknown
  function update({ content }: ToolOutput) {
    const text = content[0]?.text
    if (text && !io.signal.aborted)
      progress = io.progress(id, text).catch((error) => {
        progressError = error
      })
  }
  try {
    io.signal.throwIfAborted()
    if (!tool.deferredCheck) await io.checkTool?.(id, args)
    io.signal.throwIfAborted()
    const result = await tool.execute(id, args, io.signal, update)
    const { exitCode, truncated, snapshot, aborted } = result.details ?? {}
    outcome = {
      state: aborted ? 'aborted' : result.isError ? 'error' : 'done',
      text: result.content.map((b) => b.text).join('\n'),
      ...(name === 'bash' && Number.isSafeInteger(exitCode) && { exitCode }),
      truncated: truncated || undefined,
      snapshot,
    }
  } catch (error) {
    outcome = failure(error)
  }
  await progress
  if (progressError) throw progressError
  io.signal.throwIfAborted()
  await io.finishCall(id, outcome)
}
