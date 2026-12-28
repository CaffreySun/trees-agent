import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Node counts an empty test file as a passing process. Only a real test run
// emits a file summary before the aggregate summary.
export default async function* requireSettings(source) {
  const file = 'test/web/settings-scope.test.ts'
  let summary
  // Keep all six workbench scenarios even if a file or name filter changes.
  const executed = new Set()
  for await (const { type, data } of source) {
    if (!data.file || resolve(data.file) !== resolve(file)) continue
    if (type === 'test:summary') summary = data
    if (type === 'test:pass' && data.details.type === 'test' && !data.skip && !data.todo)
      executed.add(data.name)
  }
  const { tests, passed, failed, cancelled, skipped, todo } = summary?.counts ?? {}
  if (
    executed.size < 6 ||
    !summary?.success ||
    !tests ||
    passed !== tests ||
    failed ||
    cancelled ||
    skipped ||
    todo
  ) {
    process.exitCode = 1
    yield file +
      ' requires at least six distinct passes and no skips, cancellations or pending tests. Passed ' +
      executed.size +
      ' of ' +
      (tests ?? 0) +
      '\n'
    return
  }
  yield file + ' passed ' + passed + ' tests\n'
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'scope=passed\n')
}
