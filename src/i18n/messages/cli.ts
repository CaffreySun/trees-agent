import type { Message } from '../types.ts'

// Filled in by the module group that owns these screens. Keep the file's dot prefix.
const en = {} as const

export type CliKey = keyof typeof en
const zhCN: Record<CliKey, Message> = {}

export const cli = { en, zhCN }
