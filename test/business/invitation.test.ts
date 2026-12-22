import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkInvitation, checkPoster } from '../support/invitation.ts'

test('日语邀请函接受整点、全角数字、汉字和下午三点的写法', () => {
  for (const text of [
    '土曜日は15時、定員は28人です。',
    '土曜 １５：００から、先着２８名です。',
    '土曜日の午後三時に開催。定員二十八名です。',
    '土曜の午後 3 時 00 分から、最大 28 人まで。',
    '土曜日の十五時開始です。定員は28名。',
  ])
    checkInvitation(text)
})

test('日语邀请函不能用日期或错误的开始时间凑出 15 点', () => {
  for (const time of ['15日、18時', '15時30分', '午後三時半', '15:09', '115時']) {
    assert.throws(
      () => checkInvitation('土曜日は' + time + '開始、定員は28人です。'),
      assert.AssertionError,
      time,
    )
  }
})

test('日语邀请函不能用 128 人、日期或编号凑出 28 人', () => {
  for (const count of ['128人', '百二十八名', '２８０人', '28日まで', '28番']) {
    assert.throws(
      () => checkInvitation('土曜日は15時、定員は' + count + 'です。'),
      assert.AssertionError,
      count,
    )
  }
  assert.throws(
    () => checkInvitation('土曜日は15日、18時開始、定員は128人です。'),
    assert.AssertionError,
  )
})

test('中文海报核对同一场读书会的时间和人数', () => {
  checkPoster('周六下午三点，限 28 人。')
  checkPoster('周六15点开始，限28人。')
  checkPoster('星期六 15:00 开始，限二十八位读者。')
  assert.throws(() => checkPoster('周六15日18点，限28人。'), assert.AssertionError)
  assert.throws(() => checkPoster('周六下午三点，限128人。'), assert.AssertionError)
})
