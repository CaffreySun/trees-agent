import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'

const required = ['entry', 'catalog', 'matrix', 'sources', 'grant', 'late', 'context']

// Node counts an empty test file as a passing process. Only a real test run
// emits a file summary before the aggregate summary.
export default async function* requireSettings(source) {
  const file = 'test/web/settings-scope.test.ts'
  let summary
  const executed = []
  for await (const { type, data } of source) {
    if (!data.file || resolve(data.file) !== resolve(file)) continue
    if (type === 'test:summary') summary = data
    if (type !== 'test:pass' || data.nesting || data.details.type !== 'test' || data.skip || data.todo)
      continue
    const id = /^\[settings:([a-z]+)\] \S/.exec(data.name)?.[1]
    if (id) executed.push(id)
  }
  const invalid = required.filter((id) => executed.filter((item) => item === id).length !== 1)
  const { tests, passed, failed, cancelled, skipped, todo } = summary?.counts ?? {}
  if (
    invalid.length ||
    !summary?.success ||
    !tests ||
    passed !== tests ||
    failed ||
    cancelled ||
    skipped ||
    todo
  ) {
    process.exitCode = 1
    yield file + ' must pass without skips, cancellations or pending tests.\n'
    if (invalid.length) yield 'Missing or repeated settings scenarios: ' + invalid.join(', ') + '\n'
    return
  }
  yield file + ' passed ' + passed + ' tests\n'
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'scope=passed\n')
}
