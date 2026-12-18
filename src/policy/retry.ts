export type RetrySettings = { count: number; interval: number }
export const defaultRetry: RetrySettings = { count: 3, interval: 3 }
export const maxRetries = 100
export const maxInterval = 300
