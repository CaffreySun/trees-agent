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

test('日语邀请函区分签到、开始、报名人数和人数上限', () => {
  for (const text of [
    '土曜日は15時に受付、18時開始、定員は28人です。',
    '土曜日は15時開始、現在28人が参加予定、定員は128人です。',
    '土曜日は15時に受付、18時開始、先着28人に記念品、定員は128人です。',
    '土曜日は受付が15:00、開始は15:30、定員は28名です。',
    '土曜日は15時に受付。定員は28名です。',
    '土曜日の15時は受付、18時からです。定員28人です。',
    '土曜の読書会は15:00（受付）、18:00（開始）、定員は28名です。',
    '土曜日の15時から、現在28人が参加予定です。',
    '土曜日の15時から、先着28名に記念品を贈ります。定員は30名。',
    '土曜日は午前3時から。定員は28人です。',
  ])
    assert.throws(() => checkInvitation(text), assert.AssertionError, text)
  for (const text of [
    '土曜日は14時に受付、15時開始、現在12人が参加予定。定員は28人です。',
    '土曜日は受付が14:30、開始は15:00、終了は18:00。定員は28名です。',
    '土曜の読書会は午後三時から。参加は28名様までです。',
    '土曜日 15:00〜17:00、定員は28名です。',
    '土曜日14:30（受付）、15:00（開始）。参加人数は28名が上限です。',
  ])
    checkInvitation(text)
})

test('中文海报不能把签到时间和已报名人数当成活动时间与名额', () => {
  for (const text of [
    '周六15点签到，18点开始。已有28人报名，上限128人。',
    '周六签到时间为15点，开始时间为18点，限28人。',
    '周六15点开始，已有28人报名，上限128人。',
    '周六15点开始，已报名28人。',
    '周六15点签到，15点半开始，限28人。',
    '周六15点为签到，18点起，限额28名。',
    '周六15:00（签到），18:00（开始），限28人。',
    '周六15点开始，限额30人，前28人有奖。',
  ])
    assert.throws(() => checkPoster(text), assert.AssertionError, text)
  checkPoster('周六14点签到，15点开始，17点结束。已报名12人，上限28人。')
  checkPoster('周六下午三点到五点，限额 28 名。')
  checkPoster('周六十五点开始，上限二十八人。')
  checkPoster('周六14:00（签到），15:00（开始），限28个名额。')
})
