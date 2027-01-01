import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Locator } from 'playwright-core'
import { bench, branchHeading, button, click, shot } from '../support/browser.ts'

const pngBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
type FakeFile = { name: string; mime: string; base64: string }
function file(name: string, mime: string, content: string | Buffer): FakeFile {
  return {
    name,
    mime,
    base64: (typeof content === 'string' ? Buffer.from(content, 'utf8') : content).toString('base64'),
  }
}
async function paste(target: Locator, files: FakeFile[]) {
  await target.evaluate((el, files) => {
    const dt = new DataTransfer()
    for (const f of files) {
      const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))
      dt.items.add(new File([bytes], f.name, { type: f.mime }))
    }
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
  }, files)
}
async function drop(target: Locator, files: FakeFile[]) {
  await target.evaluate((el, files) => {
    const dt = new DataTransfer()
    for (const f of files) {
      const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))
      dt.items.add(new File([bytes], f.name, { type: f.mime }))
    }
    for (const type of ['dragenter', 'dragover', 'drop'])
      el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
  }, files)
}
function contentParts(packet: any) {
  const user = packet.messages.find((m: any) => typeof m.content !== 'string' && m.role === 'user')
  return {
    parts: (user?.content ?? []) as { type: string; text?: string; image_url?: { url: string } }[],
    text: ((user?.content ?? []) as { type: string; text?: string }[])
      .filter((p) => p.type === 'text')
      .map((p) => p.text ?? '')
      .join('\n'),
  }
}

test('分支发消息弹窗可粘贴、移除、拖入并仅发送附件，接收分支保留原件', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '调试' })
  const { branchId } = await session.fork({ from: { start: session.initialBranchId }, name: '复核' })
  const page = await window()
  await click(page, '分支操作')
  await click(page, '分支发消息')
  const dialog = page.getByRole('dialog', { name: '分支发消息' })
  await dialog.getByRole('combobox', { name: '接收分支' }).selectOption(branchId)
  const text = dialog.getByRole('textbox', { name: '消息正文' })
  const submit = button(page, '确认投递')
  assert.equal(await submit.isEnabled(), false)
  await paste(text, [file('截图.png', 'image/png', Buffer.from(pngBase64, 'base64'))])
  await dialog.getByRole('button', { name: '查看原图 截图.png' }).waitFor()
  await click(page, '移除 截图.png')
  assert.equal(await submit.isEnabled(), false)
  await drop(text, [file('复核.txt', 'text/plain', '合成样本 E417')])
  await dialog.locator('.attachment-item:not([data-status])').waitFor()
  await submit.click()
  await dialog.waitFor({ state: 'hidden' })
  await session.idle()
  const [received] = await session.history({ current: branchId })
  assert.equal(received.text, '')
  assert.deepEqual(
    received.attachments?.map((f) => f.name),
    ['复核.txt'],
  )
  assert.equal(provider.packets.length, 1)
  assert.match(JSON.stringify(provider.packets[0].messages), /合成样本 E417/)
  assert.deepEqual(await session.history({ current: session.initialBranchId }), [])
  await click(page, '复核')
  await page.locator('.attachment-item').filter({ hasText: '复核.txt' }).waitFor()
  const downloading = page.waitForEvent('download')
  await click(page, '下载 复核.txt')
  const saved = await downloading
  assert.equal(saved.suggestedFilename(), '复核.txt')
  assert.deepEqual(readFileSync(await saved.path()), Buffer.from('合成样本 E417'))
})

test('新建分支可只带图，分叉可附文字和文件，继承记录与首条任务各自保留附件', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '分叉带附件' })
  const page = await window()
  const dialog = page.locator('dialog[open]')
  for (const [action, name] of [
    ['新建分支', '截图处理'],
    ['分叉', '核对记录'],
  ]) {
    await click(page, '分支操作')
    await click(page, action)
    await dialog.getByLabel('分支名称').fill(name)
    const task = dialog.getByLabel('首条任务（可选）')
    if (action === '新建分支') {
      await dialog.locator('input[type=file]').setInputFiles({
        name: 'sample.png',
        mimeType: 'image/png',
        buffer: Buffer.from(pngBase64, 'base64'),
      })
    } else {
      await task.fill('请核对')
      await drop(task, [file('note.txt', 'text/plain', 'E417')])
    }
    await dialog.locator('.attachment-item:not([data-status])').waitFor()
    await click(page, '创建分支')
    await branchHeading(page, name).waitFor()
    await session.idle()
  }
  const target = (await session.snapshot()).branches.find((b) => b.name === '核对记录')
  assert.ok(target)
  const history = await session.history({ current: target.id })
  assert.deepEqual(
    history
      .filter((line) => line.attachments?.length)
      .map((line) => [line.text, line.attachments?.[0].name]),
    [
      ['', 'sample.png'],
      ['请核对', 'note.txt'],
    ],
  )
})

test('按编号搜索纯附件消息，预览按发送顺序显示文件名', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '查清单' })
  const page = await window()
  const names = ['清单.txt', '计划.txt']
  await drop(
    page.getByRole('textbox', { name: '消息', exact: true }),
    names.map((name) => file(name, 'text/plain', '正文不应泄露到预览')),
  )
  await page.locator('.attachment-item[data-status]').first().waitFor({ state: 'detached' })
  await click(page, '发送消息')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  const [line] = await session.history({ current: session.initialBranchId })
  assert.equal(line.text, '')
  await page.keyboard.press('Control+k')
  await page.getByLabel('关键词或记录编号').fill(line.id)
  assert.equal(await page.locator('.hit-text').innerText(), names.join('、'))
})

test('在另一项目的页面新建会话，上传、创建和首条消息都使用目标项目', async (t) => {
  let folder = ''
  const { home, window, server, provider } = await bench(t, undefined, {
    projectAccess: 'read',
    chooseDirectory: async () => folder,
  })
  folder = join(home, '项目乙')
  mkdirSync(folder)
  const page = await window()
  await click(page, '添加项目')
  await click(page, '选择文件夹')
  await click(page, '信任并打开')
  await page.locator('.project.here').filter({ hasText: '项目乙' }).waitFor()
  const project = page.locator('.nav .project').filter({ hasText: 'Atlas Web' })
  await project.getByRole('button', { name: '新建会话' }).click()
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  await input.waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  const target = (await server.desktop()).spaces.find((x) => x.root.endsWith('Atlas Web'))
  assert.ok(target)
  const uploads: string[] = []
  page.on('request', (req) => {
    if (
      req.method() === 'POST' &&
      /\/v1\/(attachments\?|sessions$|sessions\/[^/]+\/commands$)/.test(req.url())
    )
      uploads.push(req.headers()['x-trees-workspace'])
  })
  await drop(input, [file('synthetic.txt', 'text/plain', '项目甲的附件')])
  const compose = page.locator('.compose')
  await compose.getByRole('button', { name: '移除 synthetic.txt' }).waitFor()
  await compose.locator('.attachment-item[data-status]').waitFor({ state: 'detached' })
  const first = page.waitForResponse((r) => r.url().endsWith('/commands'))
  await click(page, '发送消息')
  const response = await first
  assert.deepEqual(uploads, [target.id, target.id, target.id])
  assert.ok(response.ok())
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 1)
  assert.match(JSON.stringify(provider.packets[0].messages), /项目甲的附件/)
})

for (const stage of ['首页', '已上传', '上传中', '上传失败']) {
  test(`后台版本更新时保留纯附件草稿和上传状态 · ${stage}`, async (t) => {
    const { app, window, provider } = await bench(t)
    if (stage !== '首页') await app.sessions.create({ name: '草稿测试' })
    const page = await window()
    const input = page.getByRole('textbox', { name: '消息', exact: true })
    await input.waitFor()
    let version = 'before'
    await page.route('**/v1/desktop', async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, json: { ...(await response.json()), serviceVersion: version } })
    })
    await page.reload()
    const release = Promise.withResolvers<void>()
    if (stage === '上传中' || stage === '上传失败') {
      await page.route('**/v1/attachments**', async (route) => {
        if (stage === '上传中') await release.promise
        await route.abort()
      })
    }
    try {
      await drop(input, [file('only.txt', 'text/plain', '唯一的草稿')])
      const original = page.locator('.attachment-item').filter({ hasText: 'only.txt' })
      await original.waitFor()
      if (stage === '上传失败') await button(page, '重试上传 only.txt').waitFor()
      else if (stage !== '上传中')
        await page.locator('.attachment-item[data-status]').waitFor({ state: 'detached' })
      const status = await original.getAttribute('data-status')
      const { revision, value } = await app.settings.appearance()
      version = 'after'
      await app.settings.setAppearance({ revision, value: { ...value, theme: 'dark' } })
      await page.locator('html[data-theme=dark]').waitFor()
      // A second directory update makes sure the first one's reload effect has run.
      await app.settings.setAppearance({ revision: revision + 1, value: { ...value, theme: 'light' } })
      await page.locator('html[data-theme=light]').waitFor()
      assert.equal(await original.count(), 1)
      assert.equal(await original.getAttribute('data-status'), status)
      assert.equal(provider.packets.length, 0)
    } finally {
      release.resolve()
    }
  })
}

for (const stage of ['先完成第二个', '重试第一个', '先完成第一个']) {
  test(`批量附件在预览、消息与模型中始终按拖入顺序排列 · ${stage}`, async (t) => {
    const { app, window, provider } = await bench(t)
    const session = await app.sessions.create({ name: '附件顺序' })
    const page = await window()
    const input = page.getByRole('textbox', { name: '消息', exact: true })
    const release = Promise.withResolvers<void>()
    const names = ['first.txt', 'second.txt']
    const slow = stage === '先完成第一个' ? 1 : 0
    await page.route('**/v1/attachments**', async (route) => {
      if (new URL(route.request().url()).searchParams.get('name') === names[slow]) {
        if (stage === '重试第一个' && !retried) return route.abort()
        await release.promise
      }
      return route.continue()
    })
    let retried = false
    const compose = page.locator('.compose')
    try {
      await drop(input, [
        file(names[0], 'text/plain', '第一份内容'),
        file(names[1], 'text/plain', '第二份内容'),
      ])
      await compose
        .locator('.attachment-item:not([data-status])')
        .getByText(names[1 - slow])
        .waitFor()
      assert.deepEqual(await compose.locator('.attachment-meta b').allTextContents(), names)
      if (stage === '重试第一个') {
        retried = true
        await click(page, '重试上传 first.txt')
      }
    } finally {
      release.resolve()
    }
    await compose.locator('.attachment-item:not([data-status])').nth(1).waitFor()
    assert.deepEqual(await compose.locator('.attachment-meta b').allTextContents(), names)
    await input.fill('只看第一个文件')
    await click(page, '发送消息')
    await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
    const [message] = await session.history({ current: session.initialBranchId })
    assert.deepEqual(
      message.attachments?.map((a) => a.name),
      names,
    )
    assert.match(JSON.stringify(provider.packets[0].messages), /第一份内容.*第二份内容/)
  })
}

test('新会话分次添加文件并在上传中移除前项，剩余位置和默认标题仍按拖入顺序', async (t) => {
  const { window, provider } = await bench(t)
  const page = await window()
  const task = page.getByRole('textbox', { name: '消息', exact: true })
  const release = Promise.withResolvers<void>()
  await page.route('**/v1/attachments**', async (route) => {
    if (route.request().url().includes('slow.txt')) await release.promise
    await route.continue()
  })
  try {
    await drop(task, [file('remove.txt', 'text/plain', '去掉'), file('slow.txt', 'text/plain', '先读')])
    await page.locator('.attachment-item:not([data-status])').getByText('remove.txt').waitFor()
    await click(page, '移除 remove.txt')
    await drop(task, [file('last.txt', 'text/plain', '后读')])
    await page.locator('.attachment-item:not([data-status])').getByText('last.txt').waitFor()
    assert.deepEqual(await page.locator('.attachment-meta b').allTextContents(), [
      'slow.txt',
      'last.txt',
    ])
  } finally {
    release.resolve()
  }
  await page.locator('.attachment-item[data-status]').waitFor({ state: 'detached' })
  await task.press('Enter')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  await button(page, 'slow.txt').waitFor()
  assert.match(JSON.stringify(provider.packets[0].messages), /先读.*后读/)
  assert.doesNotMatch(JSON.stringify(provider.packets[0].messages), /remove\.txt/)
})

test('已有分支可粘贴截图、拖入文件并移除，发送后清空且模型读取保留附件', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '附件输入' })
  const a = session.initialBranchId
  const page = await window()
  const composer = page.getByRole('textbox', { name: '消息', exact: true })
  await composer.waitFor()
  await paste(composer, [{ name: '报错截图.png', mime: 'image/png', base64: pngBase64 }])
  const compose = page.locator('.compose')
  await compose.getByText('报错截图.png', { exact: true }).waitFor()
  await compose.locator('img[alt="报错截图.png"]').waitFor()
  await shot(page, 'attachment-preview')
  await compose.getByRole('button', { name: '查看原图 报错截图.png' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('img.attachment-full').waitFor()
  await dialog.getByRole('button', { name: '关闭' }).click()
  await drop(composer, [
    file('排期.txt', 'text/plain', '5 月 17 日试营业，林舟负责。'),
    file('旧版.txt', 'text/plain', '旧版内容不应出现'),
  ])
  await compose.getByText('排期.txt', { exact: true }).waitFor()
  await compose.getByText('旧版.txt', { exact: true }).waitFor()
  await compose.getByRole('button', { name: '移除 旧版.txt' }).click()
  await compose.getByText('旧版.txt', { exact: true }).waitFor({ state: 'detached' })
  // Wait for all uploads to finish before sending.
  await compose.locator('.attachment-item[data-status]').waitFor({ state: 'detached' })
  await composer.fill('哪天试营业，谁负责？')
  await click(page, '发送消息')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  assert.equal(await composer.inputValue(), '')
  assert.equal(await compose.locator('.attachment-item').count(), 0)
  assert.equal(provider.packets.length, 1)
  const { parts, text } = contentParts(provider.packets[0])
  assert.ok(
    parts.some((p) => p.type === 'image_url' && p.image_url?.url.startsWith('data:image/png;base64,')),
  )
  assert.match(text, /5 月 17 日试营业，林舟负责。/)
  assert.doesNotMatch(text, /旧版内容不应出现/)
  const rows = await session.history({ current: a })
  const sent = rows.find((r) => r.text === '哪天试营业，谁负责？')
  assert.equal(sent?.attachments?.length, 2)
  assert.ok(sent?.attachments?.some((x) => x.name === '报错截图.png'))
  assert.ok(sent?.attachments?.some((x) => x.name === '排期.txt'))
  // The next message does not inherit the attachments.
  await composer.fill('继续')
  await composer.press('Enter')
  await page.getByText('收到，已完成复核。', { exact: true }).nth(1).waitFor()
  const next = (await session.history({ current: a })).find((r) => r.text === '继续')
  assert.equal(next?.attachments, undefined)
  assert.equal(await compose.locator('.attachment-item').count(), 0)
  // Sent attachments remain viewable from history after a reload, above the text like the composer.
  await page.reload()
  await page.locator('.entry').getByText('哪天试营业，谁负责？', { exact: true }).waitFor()
  await page.locator('.entry').getByRole('button', { name: '查看原图 报错截图.png' }).waitFor()
  const reading = page.locator('.entry .reading').filter({ hasText: '哪天试营业，谁负责？' })
  assert.deepEqual(
    await reading.evaluate((el) =>
      Array.from(el.children, (x) =>
        x.classList.contains('attachments')
          ? 'attachments:' + x.children.length
          : x.tagName.toLowerCase() + '.' + x.className,
      ),
    ),
    ['attachments:2', 'div.raw'],
  )
})

test('粘贴和拖入的草稿按分支各自保留，切换回来仍可继续编辑和移除', async (t) => {
  const { app, window } = await bench(t)
  const session = await app.sessions.create({ name: '分支草稿' })
  const a = session.initialBranchId
  await session.fork({ from: { start: a }, name: '回归验证' })
  const page = await window()
  async function switchBranch(name: string) {
    await click(page, name)
    await branchHeading(page, name).waitFor()
  }
  const composer = page.getByRole('textbox', { name: '消息', exact: true })
  await composer.waitFor()
  await composer.fill('分支 A 草稿')
  await paste(composer, [{ name: 'A 截图.png', mime: 'image/png', base64: pngBase64 }])
  await page.locator('.compose').getByText('A 截图.png', { exact: true }).waitFor()
  await page.locator('.compose .attachment-item[data-status]').waitFor({ state: 'detached' })
  await switchBranch('回归验证')
  assert.equal(await composer.inputValue(), '')
  assert.equal(await page.locator('.compose .attachment-item').count(), 0)
  await composer.fill('分支 B 草稿')
  await drop(composer, [file('B 排期.txt', 'text/plain', 'B 内容')])
  await page.locator('.compose').getByText('B 排期.txt', { exact: true }).waitFor()
  await page.locator('.compose .attachment-item[data-status]').waitFor({ state: 'detached' })
  await switchBranch('起始分支')
  assert.equal(await composer.inputValue(), '分支 A 草稿')
  await page.locator('.compose').getByText('A 截图.png', { exact: true }).waitFor()
  assert.equal(await page.locator('.compose').getByText('B 排期.txt', { exact: true }).count(), 0)
  await switchBranch('回归验证')
  assert.equal(await composer.inputValue(), '分支 B 草稿')
  await page.locator('.compose').getByText('B 排期.txt', { exact: true }).waitFor()
  assert.equal(await page.locator('.compose').getByText('A 截图.png', { exact: true }).count(), 0)
})

test('上传部分失败时保留整条草稿并阻止发送，重试补齐后才发出全部附件', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '上传失败' })
  const page = await window()
  const composer = page.getByRole('textbox', { name: '消息', exact: true })
  await composer.waitFor()
  let failed = false
  await page.route('**/v1/attachments**', async (route) => {
    const name = new URL(route.request().url()).searchParams.get('name')
    if (name === '失败排期.txt' && !failed) {
      failed = true
      return route.abort()
    }
    return route.continue()
  })
  await drop(composer, [
    file('保留排期.txt', 'text/plain', '5 月 17 日试营业，林舟负责。'),
    file('失败排期.txt', 'text/plain', '5 月 18 日彩排，周野负责。'),
  ])
  const compose = page.locator('.compose')
  await compose.getByText(/上传失败/).waitFor()
  // Either upload can finish first. Only completed attachments lose data-status.
  await compose
    .locator('.attachment-item:not([data-status])')
    .filter({ hasText: '保留排期.txt' })
    .waitFor()
  assert.equal(await compose.locator('.attachment-item[data-status]').count(), 1)
  await composer.fill('哪天试营业，谁负责？')
  await click(page, '发送消息')
  await page.getByText('有附件上传失败，请重试或移除后再发送。', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 0)
  assert.equal(await composer.inputValue(), '哪天试营业，谁负责？')
  assert.equal(await compose.getByText('失败排期.txt', { exact: true }).count(), 1)
  await compose.getByRole('button', { name: '重试上传 失败排期.txt' }).click()
  await compose.locator('.attachment-item[data-status]').waitFor({ state: 'detached' })
  assert.equal(await compose.getByText('保留排期.txt', { exact: true }).count(), 1)
  assert.equal(await compose.getByText('失败排期.txt', { exact: true }).count(), 1)
  await click(page, '发送消息')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 1)
  const { text } = contentParts(provider.packets[0])
  assert.match(text, /5 月 17 日试营业，林舟负责。/)
  assert.match(text, /5 月 18 日彩排，周野负责。/)
  const rows = await session.history({ current: session.initialBranchId })
  assert.equal(rows.find((r) => r.text === '哪天试营业，谁负责？')?.attachments?.length, 2)
})

for (const text of ['', '相同正文']) {
  test(`首条回执未到时另一份附件可直接发送，两次各投递一条 · ${text || '无正文'}`, async (t) => {
    const { app, window, provider } = await bench(t)
    const session = await app.sessions.create({ name: '连续发附件' })
    const page = await window()
    const first = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>()
    const sent: string[] = []
    await page.route('**/commands', async (route) => {
      const { body } = route.request().postDataJSON()
      sent.push(body.attachments[0].name)
      const response = await route.fetch()
      if (body.attachments[0].name === 'one.txt') {
        first.resolve()
        await release.promise
      }
      await route.fulfill({ response })
    })
    const input = page.getByRole('textbox', { name: '消息', exact: true })
    const send = async (name: string) => {
      await drop(input, [file(name, 'text/plain', name)])
      await page.locator('.compose .attachment-item:not([data-status])').getByText(name).waitFor()
      if (text) await input.fill(text)
      await click(page, '发送消息')
    }
    try {
      await send('one.txt')
      await first.promise
      await session.idle()
      await send('two.txt')
      assert.equal(await page.locator('.compose .attachment-item').count(), 0)
      await page.getByText('收到，已完成复核。', { exact: true }).nth(1).waitFor()
    } finally {
      release.resolve()
    }
    await page.locator('.queue-row').filter({ hasText: '正在投递' }).waitFor({ state: 'hidden' })
    assert.deepEqual(sent, ['one.txt', 'two.txt'])
    const rows = await session.history({ current: session.initialBranchId })
    assert.deepEqual(
      rows.flatMap((r) => r.attachments?.map((a) => a.name) ?? []),
      sent,
    )
    assert.equal(provider.packets.length, 2)
  })
}

test('窄屏能按文件名区分正文相同的失败消息，点第二行只重试第二份附件', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '待重试' })
  const branch = session.initialBranchId
  const page = await window(390)
  const input = page.getByRole('textbox', { name: '消息', exact: true })
  const rows = page.locator('.queue-row').filter({ hasText: '未投递' })
  const names = ['第一份.txt', '第二份.txt']
  for (const [i, name] of names.entries()) {
    const posted = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    await page.route(
      '**/commands',
      async (route) => {
        posted.resolve()
        await release.promise
        await route.continue()
      },
      { times: 1 },
    )
    await drop(input, [file(name, 'text/plain', name)])
    await page.locator('.compose .attachment-item:not([data-status])').getByText(name).waitFor()
    await input.fill('请核对')
    await click(page, '发送消息')
    try {
      await posted.promise
      await input.fill('下一份草稿')
      await session.control({
        kind: 'model',
        model: i ? 'A' : 'B',
        branch,
        guard: await session.guard(branch, 'model'),
      })
      await button(page, '切换模型')
        .filter({ hasText: i ? 'fixture' : 'small' })
        .waitFor()
    } finally {
      release.resolve()
    }
    await rows.nth(i).waitFor()
  }
  for (const [i, name] of names.entries()) {
    const row = rows.nth(i)
    assert.ok((await row.innerText()).includes('请核对\n附件：' + name))
    assert.ok((await row.ariaSnapshot()).includes(name))
    assert.ok(await row.evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await shot(page, 'failed-attachments')
  await rows.nth(1).getByRole('button', { name: '重试', exact: true }).click()
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 1)
  const [line] = await session.history({ current: branch })
  assert.deepEqual(
    line.attachments?.map((x) => x.name),
    [names[1]],
  )
  assert.equal(await rows.count(), 1)
  assert.ok((await rows.innerText()).includes(names[0]))
  assert.equal(await input.inputValue(), '下一份草稿')
})

for (const lost of [false, true]) {
  test(`只重试未投递的附件消息，保留下方新草稿 · ${lost ? '重试时丢回执' : '正常回执'}`, async (t) => {
    const { app, window, provider } = await bench(t)
    const session = await app.sessions.create({ name: '未投递的文件' })
    const branch = session.initialBranchId
    const page = await window()
    const input = page.getByRole('textbox', { name: '消息', exact: true })
    const first = Promise.withResolvers<void>(),
      ready = Promise.withResolvers<void>()
    const ids: string[] = []
    let lookups = 0
    await page.route('**/commands', async (route) => {
      ids.push(route.request().postDataJSON().operationId)
      if (ids.length === 1) {
        first.resolve()
        await ready.promise
      } else if (lost) {
        await route.fetch()
        await route.abort()
        return
      }
      await route.continue()
    })
    await page.route('**/operations/*', async (route) => {
      if (++lookups === 1) await route.abort()
      else await route.continue()
    })
    const attach = async (name: string) => {
      await drop(input, [file(name, 'text/plain', name)])
      await page.locator('.compose .attachment-item:not([data-status])').getByText(name).waitFor()
    }
    const text = lost ? '核对清单' : ''
    await attach('清单.txt')
    await input.fill(text)
    await click(page, '发送消息')
    try {
      await first.promise
      await input.fill('这句话是我接着写的')
      await attach('下一份.txt')
      await session.control({
        kind: 'model',
        model: 'B',
        branch,
        guard: await session.guard(branch, 'model'),
      })
      await button(page, '切换模型').filter({ hasText: 'small' }).waitFor()
    } finally {
      ready.resolve()
    }
    const row = page.locator('.queue-row').filter({ hasText: '未投递' })
    await row.waitFor()
    assert.equal(provider.packets.length, 0)
    const retry = row.getByRole('button', { name: '重试', exact: true })
    assert.equal(await retry.count(), 1)
    if (!text) assert.equal(await row.getByRole('button', { name: '复制正文' }).count(), 0)
    await retry.click()
    await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
    await page.locator('.queue-row').waitFor({ state: 'hidden' })
    assert.equal(await input.inputValue(), '这句话是我接着写的')
    assert.deepEqual(await page.locator('.compose .attachment-meta b').allTextContents(), ['下一份.txt'])
    assert.equal(provider.packets.length, 1)
    assert.equal(ids.length, 2)
    assert.equal(ids[0], ids[1])
    assert.equal(lookups, lost ? 2 : 0)
    const [line] = await session.history({ current: branch })
    assert.equal(line.text, text)
    assert.deepEqual(
      line.attachments?.map((a) => a.name),
      ['清单.txt'],
    )
  })
}

test('发送回执丢失时保留待核对状态，核对原投递后不重复发送', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '回执丢失' })
  const a = session.initialBranchId
  const page = await window()
  const composer = page.getByRole('textbox', { name: '消息', exact: true })
  await composer.waitFor()
  await paste(composer, [{ name: '报错截图.png', mime: 'image/png', base64: pngBase64 }])
  await page.locator('.compose .attachment-item[data-status]').waitFor({ state: 'detached' })
  await composer.fill('为什么提交失败？')
  let posts = 0,
    checks = 0
  await page.route('**/commands', async (route) => {
    posts++
    await route.fetch()
    await route.abort()
  })
  await page.route('**/operations/*', async (route) => {
    checks++
    if (checks <= 2) return route.abort()
    return route.continue()
  })
  await click(page, '发送消息')
  await page.getByText('正在核对原投递，不会自动重发。', { exact: true }).waitFor()
  await page.getByText('未查到回执，请核对历史').waitFor()
  const pending = page.locator('.queue-row').filter({ hasText: '未查到回执' })
  assert.equal(await pending.getByRole('button', { name: '重试' }).count(), 0)
  assert.doesNotMatch(await pending.innerText(), /附件：报错截图\.png/)
  assert.equal(provider.packets.length, 1)
  await click(page, '核对回执')
  await page.getByText('已核对原投递，无需重发。', { exact: true }).waitFor()
  await page.locator('.queue').waitFor({ state: 'hidden' })
  assert.equal(posts, 1)
  assert.equal(provider.packets.length, 1)
  const rows = await session.history({ current: a })
  const sent = rows.find((r) => r.text === '为什么提交失败？')
  assert.equal(sent?.attachments?.length, 1)
  assert.equal(rows.filter((r) => r.text === '为什么提交失败？').length, 1)
})

test('新会话页和已有会话的新建会话页都能粘贴或拖入附件，首条消息一起发送', async (t) => {
  const { app, window, provider } = await bench(t)
  const page = await window()
  const compose = page.locator('.compose')
  const task = page.getByRole('textbox', { name: '消息', exact: true })
  await task.waitFor()
  await paste(task, [{ name: '新会话截图.png', mime: 'image/png', base64: pngBase64 }])
  await drop(task, [file('新排期.txt', 'text/plain', '新会话排期内容')])
  await compose.getByText('新会话截图.png', { exact: true }).waitFor()
  await compose.getByText('新排期.txt', { exact: true }).waitFor()
  await compose.locator('.attachment-item[data-status]').waitFor({ state: 'detached' })
  await task.fill('请读附件')
  await click(page, '发送消息')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 1)
  const first = contentParts(provider.packets[0])
  assert.ok(first.parts.some((p) => p.type === 'image_url'))
  assert.match(first.text, /新会话排期内容/)
  const listed = await app.sessions.list()
  assert.equal(listed.items.length, 1)
  const created = await app.sessions.open(listed.items[0].id)
  const rows = await created.history({ current: created.initialBranchId })
  assert.equal(rows[0].attachments?.length, 2)

  // The new-session page shares the same workspace opening draft.
  await click(page, '新建会话')
  const next = page.locator('.compose')
  const firstTask = page.getByRole('textbox', { name: '消息', exact: true })
  await firstTask.waitFor()
  await drop(firstTask, [file('页面排期.txt', 'text/plain', '页面排期内容')])
  await next.getByText('页面排期.txt', { exact: true }).waitFor()
  await next.locator('.attachment-item[data-status]').waitFor({ state: 'detached' })
  await firstTask.fill('核对页面附件')
  await next.getByRole('button', { name: '发送消息' }).click()
  await page.locator('.entry').getByText('核对页面附件', { exact: true }).waitFor()
  await page.locator('.entry').getByText('收到，已完成复核。', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 2)
  const second = contentParts(provider.packets[1])
  assert.match(second.text, /页面排期内容/)
})

test('只发附件可以发送，新会话仅附件时用文件名命名且不带上旧附件', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '仅附件' })
  const a = session.initialBranchId
  const page = await window()
  const composer = page.getByRole('textbox', { name: '消息', exact: true })
  await composer.waitFor()
  await drop(composer, [file('排期.txt', 'text/plain', '5 月 17 日试营业，林舟负责。')])
  await page.locator('.compose .attachment-item[data-status]').waitFor({ state: 'detached' })
  assert.equal(await button(page, '发送消息').isDisabled(), false)
  await click(page, '发送消息')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  const { text } = contentParts(provider.packets[0])
  assert.match(text, /5 月 17 日试营业，林舟负责。/)
  const rows = await session.history({ current: a })
  assert.equal(rows.find((r) => r.attachments?.length)?.text, '')
  assert.equal(await page.locator('.compose .attachment-item').count(), 0)

  await click(page, '新建会话')
  const form = page.locator('.compose')
  const firstTask = page.getByRole('textbox', { name: '消息', exact: true })
  await firstTask.waitFor()
  await drop(firstTask, [file('新排期.txt', 'text/plain', '新会话排期内容')])
  await form.getByText('新排期.txt', { exact: true }).waitFor()
  await form.locator('.attachment-item[data-status]').waitFor({ state: 'detached' })
  await form.getByRole('button', { name: '发送消息' }).click()
  await page.locator('main.opening-page').waitFor({ state: 'hidden' })
  await page.locator('.entry').getByText('新排期.txt', { exact: true }).waitFor()
  await page.locator('.entry').getByText('收到，已完成复核。', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 2)
  const second = contentParts(provider.packets[1])
  assert.match(second.text, /新会话排期内容/)
  const listed = await app.sessions.list()
  assert.equal(listed.items.length, 2)
  assert.ok(listed.items.some((x) => x.name.startsWith('新排期.txt')))
})

test('确定发送失败时恢复文字和附件草稿，再次发送只提交一条', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '发送失败' })
  const page = await window()
  const composer = page.getByRole('textbox', { name: '消息', exact: true })
  await composer.waitFor()
  await paste(composer, [
    { name: '排期.txt', mime: 'text/plain', base64: Buffer.from('排期内容').toString('base64') },
  ])
  await page.locator('.compose .attachment-item[data-status]').waitFor({ state: 'detached' })
  await composer.fill('请核对排期')
  let rejected = false
  await page.route('**/commands', async (route) => {
    if (!rejected) {
      rejected = true
      return route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'invalid_request' }),
      })
    }
    return route.continue()
  })
  await click(page, '发送消息')
  await page.getByText('输入不完整或格式不正确。', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 0)
  assert.equal(await composer.inputValue(), '请核对排期')
  assert.equal(
    await page.locator('.compose .attachment-item').getByText('排期.txt', { exact: true }).count(),
    1,
  )
  await click(page, '发送消息')
  await page.getByText('收到，已完成复核。', { exact: true }).waitFor()
  assert.equal(provider.packets.length, 1)
  const { text } = contentParts(provider.packets[0])
  assert.match(text, /排期内容/)
  const rows = await session.history({ current: session.initialBranchId })
  assert.equal(rows.filter((r) => r.text === '请核对排期').length, 1)
  assert.equal(rows.find((r) => r.text === '请核对排期')?.attachments?.length, 1)
})

test('压缩命令保留正文和附件草稿，只有之后明确发送消息才会带上附件', async (t) => {
  const { app, window, provider } = await bench(t)
  const session = await app.sessions.create({ name: '压缩前后的附件' })
  const branch = session.initialBranchId
  for (const text of ['核对排期', '保留发布日期']) {
    await session.send({ to: branch, text })
    await session.idle()
  }
  const original = await session.history({ current: branch })
  const page = await window(320)
  const composer = page.getByRole('textbox', { name: '消息', exact: true })
  const draft = page.locator('.compose')
  await composer.fill('接下来核对这份文件')
  await drop(composer, [file('排期.txt', 'text/plain', '周四上午 9 点开始。')])
  await draft.getByText('排期.txt', { exact: true }).waitFor()
  await draft.locator('.attachment-item[data-status]').waitFor({ state: 'detached' })
  const pick = async (name: string) => {
    await click(page, '添加引用、命令或技能')
    const menu = page.locator('.suggestions')
    await menu.getByText(name, { exact: true }).waitFor()
    await shot(page, 'tre3-menu')
    await menu.getByText(name, { exact: true }).click()
    await draft.locator('.command-tag').waitFor()
    await shot(page, name === '压缩' ? 'tre3-direct' : 'tre3-custom')
    await click(page, '发送消息')
  }
  await pick('自定义压缩')
  await page.getByText('已选 4 条记录', { exact: true }).waitFor()
  await shot(page, 'tre3-dialog')
  await click(page, '取消')
  await pick('压缩')
  await page.locator('.entry.replaced-entry').waitFor()
  await session.idle()
  assert.equal(await composer.inputValue(), '接下来核对这份文件')
  assert.equal(await draft.locator('.attachment-item').count(), 1)
  const packets = provider.packets.filter((p) => !p.tools?.length)
  assert.equal(packets.length, 1)
  assert.doesNotMatch(JSON.stringify(packets[0]), /接下来核对这份文件|周四上午|排期\.txt/)
  assert.deepEqual(
    JSON.parse(packets[0].messages.at(-1)?.content ?? '{}').selection,
    original.map((r) => r.id),
  )
  await click(page, '发送消息')
  await draft.locator('.attachment-item').waitFor({ state: 'detached' })
  // The composer clears the draft before the send reaches the server.
  await page.locator('.entry').getByText('接下来核对这份文件', { exact: true }).waitFor()
  await session.idle()
  const messages = (await session.history({ current: branch })).filter((r) => r.kind === 'message')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].text, '接下来核对这份文件')
  assert.equal(messages[0].attachments?.[0]?.name, '排期.txt')
})
