import type { Locale, Message } from '../types.ts'
import { app } from './app.ts'
import { cli } from './cli.ts'
import { common } from './common.ts'
import { composer } from './composer.ts'
import { errors } from './errors.ts'
import { mcp } from './mcp.ts'
import { models } from './models.ts'
import { plugins } from './plugins.ts'
import { server } from './server.ts'
import { shell } from './shell.ts'

// Namespaces are merged here. Every namespace owns one dot prefix; add new
// namespaces in this list and create the same file shape under messages/.
// Keyed by the dot prefix each namespace owns, so `error.*` is registered as `error`.
export const catalogsByNamespace = {
  common,
  app,
  error: errors,
  shell,
  composer,
  mcp,
  models,
  plugins,
  server,
  cli,
} as const

const en = {
  ...common.en,
  ...app.en,
  ...errors.en,
  ...shell.en,
  ...composer.en,
  ...mcp.en,
  ...models.en,
  ...plugins.en,
  ...server.en,
  ...cli.en,
}
export type MessageKey = keyof typeof en

// TypeScript checks that every language translates each English key.
const zhCN: Record<MessageKey, Message> = {
  ...common.zhCN,
  ...app.zhCN,
  ...errors.zhCN,
  ...shell.zhCN,
  ...composer.zhCN,
  ...mcp.zhCN,
  ...models.zhCN,
  ...plugins.zhCN,
  ...server.zhCN,
  ...cli.zhCN,
}

export const catalogs: Record<Locale, Record<MessageKey, Message>> = { en, 'zh-CN': zhCN }
