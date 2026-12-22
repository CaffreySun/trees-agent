import assert from 'node:assert/strict'

// Both posters describe the same event. Match numbers with their units, including
// the entire minute field, so a date or part of a larger number cannot satisfy it.
function checkDetails(text: string) {
  const copy = text.normalize('NFKC').replace(/[*_]/g, '')
  assert.match(copy, /(?<![\d〇零一二三四五六七八九十百千万])(?:28|二十八)\s*(?:名|人|席|位)/u)
  const hours = copy
    .replace(/(?:午後|下午)\s*[3三]/g, ' 15')
    .replace(/([時时点點])\s*0{1,2}\s*分/g, '$1')
    .replace(/[時时点點]\s*(?:間|半|[\d〇零一二三四五六七八九十]+\s*[分刻])/g, ' ')
  assert.match(
    hours,
    /(?:(?<!\d)15|(?<![〇零一二三四五六七八九十百千万])十五)\s*(?::00(?!\d)|[時时点點])/u,
  )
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
