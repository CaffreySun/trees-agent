/// <reference types="node" />
// Proposed in-process interface. Only the host sees credential handles and filesystem roots.
import type { Buffer } from 'node:buffer'
import type { Attachment, Branch, Tree } from '../core/contract.ts'

type Id = string
type Scope = 'global' | 'project'
type Model = { connection: Id, model: Id }
type Workspace = {
  id: Id, directory: string, trusted: boolean, configurationVersion: number
  model: Model & { source: Scope }
  instructions: { path: string, source: Scope }[]
  skills: { id: Id, name: string, source: Scope }[]
  available: Model[]
}
type Connection = { id: Id, name: string, endpoint: string, credentialRef: string }
type View = {
  id: Id, name: string, workspaceId: Id, archived: boolean, revision: number
}
type DirectoryItem = View & {
  updated: number, pinned?: boolean, pinnedBranches?: Id[]
  branches?: (Pick<Branch, 'id' | 'name' | 'state'> & { pending: boolean, attention: boolean })[]
}
type Checked = { operationId?: Id, id: Id, revision: number }
type Impact = Pick<View,'id'|'revision'> & {
  guard: string, running: Id[], waiting: Id[], queued: number, pending: Id[]
}
type Confirmed = Checked & { guard: string }
export type Session = Pick<Tree,
  'initialBranchId' | 'snapshot' | 'read' | 'operation' | 'delivery' | 'subscribe' | 'send' | 'control'
> & {
  readonly id: Id
  release(): Promise<void>
}
export type Appearance = {
  theme: 'auto' | 'light' | 'dark'
  text: { font: 'system' | 'sans' | 'serif', px: number }
  code: { font: string, px: number }
}
interface Sessions {
  create(input: { name: string, operationId?: Id }): Promise<Session>
  list(options?: { term?: string, archived?: boolean, cursor?: string, limit?: number }): Promise<{ items: DirectoryItem[], cursor?: string }>
  pin(input: Checked & { branch?: Id, pinned: boolean }): Promise<{ id: Id }>
  open(id: Id): Promise<Session>
  rename(input: Checked & { name: string }): Promise<View>
  preview(id: Id, action: 'archive' | 'delete'): Promise<Impact>
  archive(input: Confirmed): Promise<View>
  restore(input: Checked): Promise<View>
  delete(input: Confirmed & { confirmed: true }): Promise<{ id: Id, phase: 'deleting' | 'deleted' }>
}
export interface App {
  workspace(): Promise<Workspace>
  subscribe(listener: () => void): () => void
  attachments: {
    create(input: { name?: string, mime?: string, data: Buffer }): Attachment
    content(id: Id): { info: Attachment, data: Buffer }
  }
  settings: {
    setDefault(input: Model & { source: Scope, configurationVersion: number }): Promise<void>
    saveConnection(input: Connection): Promise<void>
    appearance(): Promise<{ value: Appearance, revision: number }>
    setAppearance(input: { value: Appearance | 'reset', revision: number }): Promise<void>
  }
  sessions: Sessions
  close(): Promise<void>
}
export type OpenTrees = (input: {
  workspace: string, dataDir?: string,
  credentials?: (ref: string) => Promise<string>
}) => Promise<App>
