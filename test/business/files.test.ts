import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkRevision, uniqueEdits } from '../../src/policy/files.ts'

test('独立判断旧读者、编辑时变化、已删除或被占用的新文件与共享链接', () => {
  for (const source of [undefined, 'a', 'b']) {
    for (const before of [null, 'a', 'b']) {
      for (const current of [null, 'a', 'b']) {
        const attempt = () =>
          checkRevision({ source, before, current, links: current ? 1 : 0, path: 'A' })
        if ((source ?? null) === before && before === current) assert.doesNotThrow(attempt)
        else assert.throws(attempt, /file_changed: A/)
      }
    }
  }
  assert.throws(
    () => checkRevision({ source: 'a', before: 'a', current: 'a', links: 2, path: 'A' }),
    /linked_file/,
  )
})
test('编辑要求每处旧文本均存在且唯一，包括相互重叠的重复文本', () => {
  const text = 'aaaa 记录甲 记录乙'
  assert.doesNotThrow(() => uniqueEdits(text, [{ oldText: '甲' }, { oldText: '乙' }]))
  for (const oldText of ['', '丙', '记录', 'aaa'])
    assert.throws(() => uniqueEdits(text, [{ oldText: '甲' }, { oldText }]), /non_unique_match/)
  assert.throws(() => uniqueEdits(text, []), /non_unique_match/)
})
