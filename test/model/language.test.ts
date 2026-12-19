import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { openTrees } from '../../src/sdk/index.ts'
import { inspect, live } from '../support/model.ts'

function checkInvitation(text: string) {
  const invitation = text.normalize('NFKC')
  assert.match(invitation, /土曜/)
  assert.match(invitation, /\p{Script=Hiragana}/u)
  assert.match(invitation, /28|二十八/)
  assert.match(invitation, /15|午後\s*(3|三)|十五/)
  assert.doesNotMatch(invitation, /sábado|Saturday|samedi/i)
}

test('同一会话切换语言，回复和交付文件分别遵循用户要求', async (t) => {
  const { options } = live(t, 10)
  writeFileSync(join(options.workspace, 'AGENTS.md'), '活动信息以主办方确认的时间和人数为准。')
  const app = await openTrees({
    ...options,
    allowEffect: (effect) =>
      effect.kind === 'write' && ['invite.txt', 'poster.txt'].includes(effect.path),
  })
  try {
    const s = await app.sessions.create({ name: 'Book club' })
    const to = s.initialBranchId
    async function ask(text: string) {
      await s.send({ to, text })
      await s.idle()
      const result = await inspect(t, s, to)
      assert.equal(result.b.state, 'idle')
      return result.answer
    }
    const invitation = await ask(
      'El club de lectura se reúne el sábado a las 15:00, con un máximo de 28 personas. Escribe una invitación breve en invite.txt. Confírmame en una frase el día y el límite de plazas.',
    )
    const file = (name: string) => readFileSync(join(options.workspace, name), 'utf8')
    for (const text of [invitation, file('invite.txt')]) {
      assert.match(text, /sábado/i)
      assert.match(text, /28|veintiocho/i)
      assert.doesNotMatch(text, /\p{Script=Han}/u)
    }
    const followUp = await ask('Which day of the week is the event? Answer in a sentence.')
    assert.match(followUp, /Saturday/i)
    const confirmation = await ask(
      'Make a Japanese version of the invitation in poster.txt. Reply to me in French with a sentence confirming the day and capacity.',
    )
    assert.match(confirmation, /samedi/i)
    assert.match(confirmation, /28|vingt-huit/i)
    checkInvitation(file('poster.txt'))
  } finally {
    await app.close()
  }
})

test('用法语委派给空白分支，日语邀请函只发回一次，主分支用法语确认', async (t) => {
  const { options } = live(t, 12)
  const app = await openTrees({ ...options, readOnly: true })
  try {
    const s = await app.sessions.create({ name: 'Book Club' })
    const to = s.initialBranchId
    await s.send({
      to,
      text: 'Nous organisons un club de lecture samedi à 15 h, pour 28 personnes au maximum. Crée une branche de conversation vide nommée Affiche, sans lui transmettre l’historique. Confie-lui la rédaction d’une invitation en japonais qui précise le jour, l’heure et le nombre de places. Demande-lui de renvoyer uniquement cette invitation ici dans un seul message. Ne la rédige pas toi-même. Quand tu l’auras reçue, confirme-moi le jour et le nombre de places en une phrase.',
    })
    await s.idle()
    const { branches, relations } = await s.snapshot()
    const { rows, answer } = await inspect(t, s, to)
    assert.equal(branches.length, 2)
    const poster = branches.find((b) => b.name === 'Affiche')
    assert.ok(poster)
    const child = await inspect(t, s, poster.id)
    assert.equal(poster.origin?.record, null)
    assert.equal(child.rows[0].from, to)
    assert.equal(relations.length, 2)
    const replies = rows.filter((r) => r.from === poster.id)
    assert.equal(replies.length, 1)
    checkInvitation(replies[0].text)
    assert.equal(rows.at(-1)?.kind, 'response')
    assert.match(answer, /samedi/i)
    assert.match(answer, /28|vingt[- ]huit/i)
    assert.ok(branches.every((b) => b.state === 'idle'))
  } finally {
    await app.close()
  }
})
