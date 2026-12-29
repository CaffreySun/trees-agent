import { TreesError } from './ledger.ts'
export async function interruptible<T>(
  controller: Pick<AbortController, 'signal'>,
  work: () => Promise<T>,
) {
  const { signal } = controller
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers<never>()
  const cancel = () => cancelled.reject(new TreesError('aborted'))
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await Promise.race([work(), cancelled.promise])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
