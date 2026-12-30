/** Only the declaration is included in the request and its capacity estimate. */
export interface ToolDeclaration {
  name: string
  description: string
  parameters: object
}

export interface ToolOutput {
  content: { type: 'text'; text: string }[]
  isError?: boolean
  details: {
    truncated?: boolean
    exitCode?: number
    snapshot?: unknown
    aborted?: boolean
    bytes?: number
  }
}

/** A single turn's binding to a host tool. Its lifetime ends with the execution. */
export interface RuntimeTool extends ToolDeclaration {
  label: string
  pluginId?: string
  /** The host calls Turn.checkTool after its own authorization, before dispatch. */
  deferredCheck?: boolean
  execute(
    callId: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
    progress?: (update: ToolOutput) => void,
  ): Promise<ToolOutput>
}
