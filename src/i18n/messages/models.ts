import type { Message } from '../types.ts'

// Filled in by the module group that owns these screens. Keep the file's dot prefix.
const en = {} as const

export type ModelsKey = keyof typeof en
const zhCN: Record<ModelsKey, Message> = {}

export const models = { en, zhCN }
