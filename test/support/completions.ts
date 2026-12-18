export const fixture = {
  model: 'fixture',
  provider: 'local',
  apiKey: 'testing-only',
  baseUrl: 'http://127.0.0.1:9999/v1',
  maxTokens: 2048,
  contextWindow: 64000,
}
export function frames(
  text: string,
  calls: { name: string; args: unknown; id?: string }[] = [],
  finish: string | null = calls.length ? 'tool_calls' : 'stop',
  trailing?: string,
) {
  const events: unknown[] = []
  const delta = (data: unknown, finish_reason: string | null = null) =>
    events.push({
      id: 'c',
      object: 'chat.completion.chunk',
      model: 'fixture',
      created: 12,
      choices: [{ index: 0, delta: data, finish_reason }],
    })
  delta({ role: 'assistant' })
  for (const content of [text.slice(0, 2), text.slice(2)]) if (content) delta({ content })
  for (const [index, call] of calls.entries()) {
    const args = JSON.stringify(call.args)
    delta({
      tool_calls: [
        {
          index,
          id: call.id ?? 'c' + index,
          type: 'function',
          function: { name: call.name, arguments: args.slice(0, 5) },
        },
      ],
    })
    delta({ tool_calls: [{ index, function: { arguments: args.slice(5) } }] })
  }
  if (trailing) delta({ content: trailing })
  if (finish) delta({}, finish)
  return new Response(
    events.map((x) => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}
export type Packet = {
  model: string
  messages: {
    role: string
    content: string
    tool_call_id?: string
    tool_calls?: { function: { name: string; arguments: string } }[]
  }[]
  tools?: { function: { name: string; description: string } }[]
}
export function capture(
  reply: (packet: Packet, index: number, signal?: AbortSignal | null) => Response | Promise<Response>,
) {
  const packets: Packet[] = []
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (!String(url).endsWith('/chat/completions') || init?.redirect !== 'error')
      throw Error('wrong transport')
    const input = JSON.parse(String(init?.body))
    return reply(input, packets.push(input) - 1, init?.signal)
  }
  return { fetch, packets }
}

/** Pause an actual SSE response after the text deltas, before tool arguments/finish. */
export async function pauseStream(response: Response, released: Promise<void>) {
  const wire = await response.text()
  const tool = wire.indexOf('"tool_calls":')
  const at = wire.lastIndexOf('data: ', tool === -1 ? wire.lastIndexOf('"finish_reason":"stop"') : tool)
  if (at <= 0) throw Error('invalid fixture stream')
  let ended = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.from(wire.slice(0, at)))
      released.then(() => {
        if (ended) return
        controller.enqueue(Buffer.from(wire.slice(at)))
        controller.close()
      })
    },
    cancel() {
      ended = true
    },
  })
  return new Response(stream, { headers: response.headers })
}
