import { z } from 'zod'
import { maxAttachmentBytes, maxAttachments } from '../core/attachments.ts'
import { TreesError } from '../core/index.ts'
export const key = z.string().min(1).max(256).regex(/\S/)
export const thinking = z.enum(['off', 'on', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const content = z.string().regex(/\S/)
const num = z.number().int().nonnegative()
const common = { branch: key, guard: key }
const range = z.strictObject({ view: key, firstSegment: key, lastSegment: key })
const focus = z.string().optional()
const attachment = z.strictObject({
  id: key,
  name: z.string().min(1).max(300),
  mime: z.string().min(1).max(128),
  size: z.number().int().nonnegative().max(maxAttachmentBytes),
  kind: z.enum(['image', 'text', 'binary']),
})
const direct = {
  text: z.string(),
  attachments: z.array(attachment).max(maxAttachments).optional(),
}
const message = {
  ...direct,
  skills: z.array(key).optional(),
  mentions: z
    .array(
      z.strictObject({
        kind: z.enum(['path', 'branch']),
        id: content,
        span: z.tuple([num, num]).optional(),
      }),
    )
    .optional(),
}
export const command = z.strictObject({
  sessionId: key,
  epoch: key,
  operationId: key,
  modelGuard: key.optional(),
  body: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('send'), to: key, ...message }),
    z
      .strictObject({ kind: z.literal('sendDirect'), ...common, to: key, ...direct })
      .refine((m) => m.text.trim() || m.attachments?.length),
    z.strictObject({ kind: z.literal('sendSummary'), ...common, to: key, range, focus }),
    z.strictObject({
      kind: z.literal('replace'),
      ...common,
      range: range.extend({ confirmed: z.literal(true) }),
      focus,
      mode: z.enum(['omit', 'summary']).optional(),
    }),
    z.strictObject({
      kind: z.literal('forkSegment'),
      ...common,
      model: key.optional(),
      name: key.optional(),
      task: z.union([content, z.strictObject(message)]).optional(),
      at: z.union([z.literal('root'), z.strictObject({ view: key, segment: key })]),
    }),
    z.strictObject({ kind: z.literal('rename'), ...common, name: key }),
    z.strictObject({
      kind: z.literal('model'),
      ...common,
      model: key,
      thinking: thinking.optional(),
    }),
    z.strictObject({ kind: z.literal('cancelDelivery'), ...common, messageId: key }),
    z.strictObject({
      kind: z.literal('acceptReference'),
      ...common,
      messageId: key,
      confirmed: z.literal(true),
    }),
    z.strictObject({ kind: z.literal('processPrefix'), ...common, messages: z.array(key).nonempty() }),
    z.strictObject({ kind: z.enum(['retryJob', 'cancelJob']), ...common, jobId: key }),
    z.strictObject({ kind: z.enum(['resume', 'stop', 'continue', 'drain']), ...common }),
    z.strictObject({
      kind: z.literal('deleteBranch'),
      ...common,
      confirmed: z.literal(true),
      stop: z.literal(true).optional(),
    }),
    z.strictObject({ kind: z.literal('grant'), guard: key }),
    z.strictObject({ kind: z.literal('pauseAll'), expected: key }),
  ]),
})
export function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body)
  if (!parsed.success) throw new TreesError('invalid_request')
  return parsed.data
}
