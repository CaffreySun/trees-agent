import assert from 'node:assert/strict'

function quantities(copy: string, pattern: RegExp) {
  return Array.from(copy.matchAll(pattern), (match) => ({
    value: match[0],
    before: copy.slice(0, match.index),
    after: copy.slice(match.index + match[0].length),
  }))
}

// The fixtures describe a start time and a capacity. A check-in time or
// attendance count is a different fact, even if the number and unit match.
function checkDetails(text: string) {
  const copy = text
    .normalize('NFKC')
    .replace(/[\s*_()]/g, '')
    // Keep the weekday out of the hour in 周六十五点 and 周六15点.
    .replace(/(?:周|星期|礼拜)六/g, '$& ')
  const times = quantities(
    copy,
    /(?:午後|午前|下午|上午)?[\d〇零一二三四五六七八九十百千万]+(?::\d+|[時时点點](?!間|间)(?:半|[\d〇零一二三四五六七八九十]+[分刻])?)/gu,
  ).filter(
    ({ before, after }) =>
      !/(?:受付|開場|集合|終了|締切|签到|入场|报名|结束|截止)(?:開始|开始|時間|时间)?[はが为于:]*$/.test(
        before,
      ) &&
      !/^(?:に|は|から|より|为|是)?(?:受付|開場|集合|終了|締切|签到|入场|报名|结束|截止)/.test(after),
  )
  const starts = times.filter(
    ({ before, after }) =>
      /(?:開始|開催|開演|开始|开场|开讲|举行)(?:時刻|時間|时间)?[はが为于:]*$/.test(before) ||
      /^(?:に|から|より)?(?:開始|開催|始ま|開演|スタート|开始|开场|开讲|举行)/.test(after),
  )
  // A short invitation can give just the time, or a start–end range.
  const opening = starts.length ? starts : times.slice(0, 1)
  assert.ok(opening.length, '缺少读书会开始时间')
  for (const { value } of opening)
    assert.match(
      value,
      /^(?:15|十五|(?:午後|下午)[3三])(?::00|[時时点點](?:0{1,2}分)?)$/u,
      '读书会应在 15 点整开始',
    )

  const capacity = quantities(copy, /[\d〇零一二三四五六七八九十百千万]+(?:个名额|[名人席位])/gu).filter(
    ({ before, after }) =>
      /(?:定員|最大|上限|限定|限额|限招|名额|最多|限|不超过)(?:人数)?[はが为是:]*$/.test(before) ||
      /^(?:様)?(?:まで|限定|[が为]?上限|为限|以内)/.test(after) ||
      (/先着:?$/.test(before) && !/^(?:様)?(?:に|へ)(?:記念品|プレゼント|特典)/.test(after)),
  )
  assert.ok(capacity.length, '缺少读书会人数上限')
  for (const { value } of capacity)
    assert.match(value, /^(?:28|二十八)(?:个名额|[名人席位])$/u, '读书会应限 28 人')
}

export function checkInvitation(text: string) {
  const invitation = text.normalize('NFKC')
  assert.match(invitation, /土曜/)
  assert.match(invitation, /\p{Script=Hiragana}/u)
  checkDetails(invitation)
  assert.doesNotMatch(invitation, /sábado|Saturday|samedi/i)
}

export function checkPoster(text: string) {
  assert.match(text, /周六|星期六|礼拜六/)
  checkDetails(text)
}
