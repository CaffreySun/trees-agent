import type { Message } from '../types.ts'

// Filled in by the module group that owns these screens. Keep the file's dot prefix.
const en = {} as const

export type ShellKey = keyof typeof en
const zhCN: Record<ShellKey, Message> = {}

export const shell = { en, zhCN }
