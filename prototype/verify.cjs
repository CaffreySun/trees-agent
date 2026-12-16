// Run with Playwright Core and an installed Chromium browser.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const url = pathToFileURL(path.join(__dirname, 'index.html')).href;
const failures = [];
const checks = [];
async function suite() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true });
  async function test(name, run, opts = {}) {
    const context = await browser.newContext({
      viewport: opts.viewport || { width: 1440, height: 960 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage(),
      errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(3500);
    const clickAction = (a, scope = page) => scope.locator('[data-act="' + a + '"]:visible').first().click();
    const openView = (id) => page.locator('[data-act="tab"][data-id="' + id + '"]').click();
    const act = async (a, scope = page) => {
      if (scope === page) {
        if (['fork', 'direct', 'rename-branch'].includes(a)) await clickAction('details');
        if (['compress', 'summary-send', 'versions'].includes(a)) await openView('context');
        if (['continue', 'stop'].includes(a) && !(await page.locator('#draft').count())) await openView('chat');
        if (a === 'return-chat') return openView('chat');
        if (a === 'new-session') return clickAction(a, page.locator('.current-project'));
        if (a === 'session-menu') {
          const row = page.locator('.session-row.current');
          await row.hover();
          return clickAction(a, row);
        }
        if (await page.locator('#session-actions:popover-open').count()) {
          if (await page.locator('#session-actions [data-act="' + a + '"]').count())
            return clickAction(a, page.locator('#session-actions'));
        }
      }
      await clickAction(a, scope);
    };
    const branch = async (name) => {
      if (!(await page.locator('.nav').isVisible())) await act('toggle-nav');
      const preview = page.locator('.branch-link').filter({has:page.getByText(name,{exact:true})});
      if (await preview.count()) return preview.click();
      await clickAction('all-branches');
      await page.locator('#tree-query').fill(name);
      await page.locator('.tree-link').filter({hasText:name}).first().click();
    };
    const snapshot = () =>
      page.evaluate(() => {
        const s = sNow(),
          b = bNow();
        return {
          id: b.id,
          name: b.name,
          model: b.model,
          state: b.state,
          queue: b.queue.map((q) => q.body),
          path: [...b.path],
          turns: b.path.map((k) => s.segments[k].records.map((r) => ({ ...s.records[r] }))),
          versions: b.versions.length,
          pending: b.pending.length,
          active: b.active,
        };
      });
    const fork = async (name, point, task) => {
      await act('fork');
      await page.locator('#branch-name').fill(name);
      if (point !== undefined) await page.locator('#fork-point').selectOption({ index: point });
      if (task) await page.locator('#first-task').fill(task);
      await act('confirm-fork');
    };
    const chat = async (text) => {
      if (!(await page.locator('#draft').count())) await openView('chat');
      await page.locator('#draft').fill(text);
      await page.locator('#draft').press('Enter');
    };
    const settle = () => page.clock.fastForward(5100);
    const choose = async (a, id) =>
      page
        .locator('[data-act="' + a + '"][data-id="' + id + '"]:visible')
        .first()
        .click();
    const compress = async (from, to, fail = false) => {
      await act('compress');
      await page.locator('#range-from').selectOption({ index: from });
      await page.locator('#range-to').selectOption({ index: to });
      if (fail) {
        await page.getByText('原型验证条件').click();
        await page.locator('#fail-cap').check();
      }
      await act('apply-range');
    };
    try {
      await page.goto(url);
      await page.clock.install();
      await run({ p: page, act, branch, snapshot, chat, settle, fork, choose, compress, context });
      assert.deepEqual(errors, []);
      checks.push(name);
      console.log('PASS', name);
    } catch (e) {
      failures.push(name);
      console.error('FAIL', name, e.message.slice(0, 850));
    } finally {
      await context.close();
    }
  }
  await test('工作台、分支关系、来源、工具与草稿', async ({ p, act, branch, snapshot }) => {
    assert.equal(await p.locator('.session-branches .branch-link').count(), 4);
    assert.equal((await snapshot()).name, '前端实现');
    await p.locator('#draft').fill('仅前端的草稿');
    await branch('回归验证');
    assert.equal(await p.locator('#draft').inputValue(), '');
    await p.locator('.chat-body summary').last().click();
    assert.match(await p.locator('.chat-body').innerText(), /E104/);
    await branch('前端实现');
    assert.equal(await p.locator('#draft').inputValue(), '仅前端的草稿');
    await act('source', p.locator('.chat-body'));
    assert.match(await p.locator('#modal').innerText(), /发送位置[\s\S]*首次写入位置[\s\S]*确认游标分页约定/);
  });
  await test('较早段末分叉、模型继承、空起点与改名', async ({ p, act, fork, snapshot }) => {
    const orig = await snapshot();
    await fork('前缀验证', 1);
    let b = await snapshot();
    assert.deepEqual(b.path, orig.path.slice(0, 1));
    assert.equal(b.model, orig.model);
    assert.equal(b.state, 'idle');
    await act('model');
    await p.locator('#branch-model').selectOption('m2');
    await act('set-model');
    await fork('空分支', 0);
    b = await snapshot();
    assert.deepEqual(b.path, []);
    assert.equal(b.model, 'm2');
    await act('rename-branch');
    await p.locator('#edit-name').fill('从零验证');
    await act('save-branch-name');
    assert.equal((await snapshot()).name, '从零验证');
  });
  for (const [name, start, end] of [
    ['开头', 0, 0],
    ['中段', 1, 1],
    ['末尾', 2, 2],
    ['全部', 0, 2],
  ]) {
    await test('连续整段压缩 · ' + name, async ({ snapshot, compress, act, p, branch }) => {
      const a = await snapshot();
      await compress(start, end);
      let b = await snapshot();
      assert.equal(b.turns[start][0].role, 'summary');
      assert.deepEqual(b.turns[start][0].refs.ids, a.path.slice(start, end + 1));
      assert.deepEqual(
        b.turns
          .slice(0, start)
          .flat()
          .map((r) => r.id),
        a.turns
          .slice(0, start)
          .flat()
          .map((r) => r.id),
      );
      assert.deepEqual(
        b.turns
          .slice(start + 1)
          .flat()
          .map((r) => r.id),
        a.turns
          .slice(end + 1)
          .flat()
          .map((r) => r.id),
      );
      assert.equal(b.state, 'idle');
      await act('versions');
      await act('past');
      await act('segment');
      await act('fork-at');
      await p.locator('#branch-name').fill('旧版本分叉');
      await act('confirm-fork');
      assert.deepEqual((await snapshot()).path, a.path.slice(0, 1));
      await branch('回归验证');
      assert.deepEqual((await snapshot()).path.slice(0, 2), a.path.slice(0, 2));
    });
  }
  await test('直接发送、历史选段发送、取消、队列归属与接收位置', async ({
    p,
    act,
    choose,
    branch,
    snapshot,
    settle,
    compress,
  }) => {
    await compress(1, 1);
    const original = await snapshot();
    const qa = { label: '回归验证 · 已停止' };
    await act('direct');
    await p.locator('#target').selectOption(qa);
    await p.locator('#direct-text').fill('先不要复测');
    await act('apply-direct');
    await act('versions');
    await act('past');
    await act('summary-send');
    await p.locator('#target').selectOption(qa);
    await p.locator('#range-from').selectOption({ index: 1 });
    await p.locator('#range-to').selectOption({ index: 2 });
    await act('apply-range');
    assert.deepEqual((await snapshot()).path, original.path);
    await branch('回归验证');
    const before = await snapshot();
    assert.equal(before.queue.length, 2);
    await act('cancel-q');
    assert.equal((await snapshot()).queue.length, 1);
    await act('drain');
    await settle();
    const after = await snapshot();
    const msg = after.turns
      .flat()
      .filter((r) => r.role === 'branch')
      .at(-1);
    assert.equal(msg.sender, original.id);
    assert.equal(msg.refs.ids.length, 2);
    assert.ok(msg.sendPoint && msg.receivePoint);
  });
  await test('主动省略 · 确认后只留下提示，压缩失败选项不影响省略，仍能回到原段', async ({p,act,branch}) => {
    await branch('回归验证');
    await act('compress');
    assert.match(await p.locator('#range-preview').innerText(), /替换为摘要/);
    await p.getByText('原型验证条件').click();
    await p.locator('#fail-cap').check();
    await p.locator('#slow-summary').check();
    await p.getByRole('radio',{name:'主动省略'}).check();
    assert.ok(await p.locator('#summary-focus').isHidden());
    assert.match(await p.locator('#range-preview').innerText(), /不生成摘要/);
    await p.getByRole('button',{name:'确认省略'}).click();
    const tail = p.locator('.seg-entry').last();
    assert.match(await tail.innerText(), /省略记录/);
    assert.doesNotMatch(await tail.innerText(), /E104|压缩摘要/);
    await tail.click();
    await act('source',p.locator('#modal'));
    assert.match(await p.locator('#modal-title').innerText(), /省略/);
    await p.locator('#modal .tool-group summary').click();
    assert.match(await p.locator('#modal').innerText(), /E104/);
    await act('open-ref');
    assert.match(await tail.innerText(), /检查失败重试/);
    assert.ok(await p.locator('.historybar').isVisible());
  });
  async function omit(p, act, start, end = start) {
    await act('compress');
    await p.locator('#range-from').selectOption({index:start});
    await p.locator('#range-to').selectOption({index:end});
    await p.getByRole('radio',{name:'主动省略'}).check();
    await act('apply-range');
  }
  await test('主动省略 · 先等共享响应，后项重选之前不处理排队消息，输入保留范围和出处', async ({p,act,chat,fork,compress,settle,snapshot})=>{
    await p.clock.pauseAt(new Date(await p.evaluate(()=>Date.now()+500)));
    await chat('正在检查');
    await fork('协作等待',undefined,'完成后再复核');
    await omit(p,act,0);
    await compress(1,1);
    const before = await snapshot();
    assert.equal(before.versions,0);
    assert.equal(before.pending,2);
    assert.match(await p.locator('.queue').innerText(),/等待前一项省略/);
    await settle();
    assert.equal((await snapshot()).versions,1);
    assert.match(await p.locator('.queue').innerText(),/选区已失效/);
    assert.deepEqual((await snapshot()).queue,['完成后再复核']);
    await act('reselect-job');
    await p.locator('#range-from').selectOption({index:1});
    await p.locator('#range-to').selectOption({index:1});
    await act('apply-range');
    const after = await snapshot();
    assert.equal(after.versions,2);
    assert.deepEqual(after.turns.slice(0,2).map(rows=>rows[0].role),['omission','summary']);
    assert.equal(after.turns.at(-1)[0].body,'完成后再复核');
    await act('return-chat');
    await act('request-view',p.locator('.message.agent').last());
    const hint = p.locator('#modal .refbox').first();
    assert.match(await hint.innerText(),/省略记录[\s\S]*原第 1 段/);
    await act('source',hint);
    assert.match(await p.locator('#modal-title').innerText(),/省略记录的来源/);
  });
  await test('主动省略 · 重选保持主动省略，停止和重开不补做尚未生效的省略', async ({p,act,chat,compress,snapshot})=>{
    await p.clock.pauseAt(new Date(await p.evaluate(()=>Date.now()+500)));
    await compress(0,0,true);
    await omit(p,act,1);
    await act('retry-job');
    await act('reselect-job');
    assert.ok(await p.getByRole('radio',{name:'主动省略'}).isChecked());
    await act('apply-range');
    await chat('等这轮结束');
    await omit(p,act,0);
    const before = await snapshot();
    assert.equal(before.pending,1);
    assert.equal(before.versions,2);
    await act('stop');
    await p.reload();
    const after = await snapshot();
    assert.deepEqual(after.path,before.path);
    assert.equal(after.versions,2);
    assert.equal(after.pending,0);
    assert.equal(after.turns.flat().filter(r=>r.role==='omission').length,1);
  });
  await test('主动省略 · 与摘要分别编号，重开后可从提示和原出处分别分叉', async ({p,act,branch,compress,chat,settle,fork,choose}) => {
    await branch('回归验证');
    await act('continue');
    await settle();
    await chat('保留最后的结论');
    await settle();
    await compress(0,0);
    await omit(p,act,1,2);
    assert.equal(await p.locator('.seg-entry').count(),3);
    await fork('从省略处继续',2);
    await choose('tab','context');
    assert.equal(await p.locator('.seg-entry').count(),2);
    assert.match(await p.locator('.seg-entry').last().innerText(),/省略记录/);
    await branch('回归验证');
    await compress(1,2);
    await p.reload();
    await act('versions');
    const versions = await p.locator('#modal [data-act="past"]').allInnerTexts();
    assert.match(versions[0],/第 2 次压缩前/);
    assert.match(versions[1],/第 1 次省略前/);
    assert.match(versions[2],/第 1 次压缩前/);
    await act('close');
    await act('search');
    await p.locator('#scope').selectOption('branch');
    await p.locator('#query').fill('E104');
    assert.equal(await p.locator('#matches .entry').count(),0);
    await p.locator('#include-refs').check();
    await act('hit');
    assert.ok(await p.locator('.historybar').isVisible());
    await fork('从原文继续',3);
    await choose('tab','context');
    assert.equal(await p.locator('.seg-entry').count(),3);
    assert.match(await p.locator('.seg-entry').last().innerText(),/检查失败重试/);
  });
  await test('递归检索压缩前原文、区间范围与结果定位', async ({ p, act, branch, compress, chat, settle }) => {
    await branch('回归验证');
    await compress(0, 2);
    await act('continue');
    await settle();
    await chat('补充讨论');
    await settle();
    await compress(0, 2);
    await act('search');
    await p.locator('#query').fill('E104');
    await p.locator('#scope').selectOption('branch');
    assert.equal(await p.locator('#matches .entry').count(), 0);
    await p.locator('#include-refs').check();
    assert.ok((await p.locator('#matches .entry').count()) > 0);
    await p.locator('#scope').selectOption('range');
    assert.ok((await p.locator('#matches .entry').count()) > 0);
    await act('hit');
    assert.ok(await p.locator('.historybar').count());
    await act('present');
  });
  await test('同一记录从两次压缩前和当前分别分叉，重开后仍能区分', async ({p,act,snapshot,compress,fork}) => {
    const initial = await snapshot();
    const rid = initial.turns.at(-1).at(-1).id;
    await compress(0,0);
    const middle = await snapshot();
    await compress(0,1);
    const current = await snapshot();
    await p.reload();
    for (const [label, base] of [['第 1 次压缩前',initial],['第 2 次压缩前',middle],['当前上下文',current]]) {
      await act('search');
      await p.locator('#query').fill(rid);
      assert.equal(await p.locator('#matches .entry').count(),1);
      await act('hit');
      await p.getByRole('button',{name:'前端实现 · ' + label,exact:true}).click();
      assert.deepEqual(await p.evaluate(()=>pathNow()),base.path);
      await fork('复查' + label);
      const child = await snapshot();
      assert.deepEqual(child.path,base.path);
      assert.equal(child.turns.at(-1).at(-1).id,rid);
    }
  });
  const openLogExample = p => p.goto(url + '?example=tool-results');
  await test('大输出 · 后台响应结束后仍能看到搜到的原始日志行', async ({p,act,chat,settle})=>{
    await openLogExample(p);
    await p.clock.pauseAt(new Date(await p.evaluate(()=>Date.now()+500)));
    await chat('继续排查');
    await act('search');
    await p.locator('#scope').selectOption('branch');
    await p.locator('#query').fill('E104');
    await act('hit');
    const log = p.locator('.chat-body .log-lines');
    const top = await log.evaluate(el=>el.scrollTop);
    assert.ok(top>0);
    await log.focus();
    await settle();
    assert.equal(await log.evaluate(el=>el.scrollTop),top);
    assert.equal(await log.locator('.hit-term').textContent(),'E104');
    assert.ok(await log.evaluate(el=>el===document.activeElement));
  });
  await test('大输出 · 验证入口另开长日志样例，不覆盖当前分支和草稿', async ({p,act})=>{
    await p.locator('#draft').fill('保留工作');
    await act('model');
    await p.getByText('原型验证条件').click();
    const [sample] = await Promise.all([
      p.waitForEvent('popup'), p.getByRole('link',{name:'打开长日志样例'}).click(),
    ]);
    await sample.locator('#draft').waitFor({timeout:3500});
    assert.match(await sample.title(),/重试日志排查/);
    await sample.close();
    await act('close');
    assert.equal(await p.locator('#draft').inputValue(),'保留工作');
  });
  await test('工具省略 · 搜索引用原文能展开日志，从命中处分叉仍沿用当时的省略提示', async ({p,act,fork,chat,settle})=>{
    await openLogExample(p);
    await chat('继续排查');
    await settle();
    await omit(p,act,0);
    await p.reload();
    await act('search');
    await p.locator('#scope').selectOption('branch');
    await p.locator('#query').fill('E104');
    assert.equal(await p.locator('#matches .entry').count(),0);
    await p.locator('#include-refs').check();
    await act('hit');
    assert.ok(await p.locator('.historybar').isVisible());
    const hit = p.locator('.chat-body .tool-group');
    assert.match(await hit.innerText(),/已省略/);
    assert.equal(await hit.locator('.hit-term').innerText(),'E104');
    await fork('从命中原文继续',1);
    await changeWindow(p,act,'m2');
    await chat('核对');
    await act('request-view',p.locator('.message.agent').last());
    assert.doesNotMatch(await p.locator('#modal .tool-group').textContent(),/E104/);
  });
  await test('工具省略 · 发送后才省略的日志不改变发送位置的分叉', async ({p,act,branch,chat,settle,fork})=>{
    await openLogExample(p);
    await act('direct');
    await p.locator('#direct-text').fill('请复核原始日志');
    await act('apply-direct');
    await chat('继续排查');
    await settle();
    await branch('独立复核');
    await act('source',p.locator('.message'));
    await act('open-point');
    assert.equal(await p.locator('.chat-body .message.user').count(),1);
    await fork('从发送位置复核',1);
    await changeWindow(p,act,'m2');
    await chat('核对');
    await act('request-view',p.locator('.message.agent').last());
    assert.match(await p.locator('#modal .tool-group').textContent(),/E104/);
  });
  await test('大输出 · 工具详情区分已保存范围和余下日志，查看原文不改变对话', async ({p,act,choose})=>{
    await openLogExample(p);
    const group = p.locator('.chat-body .tool-group').first();
    await group.locator('summary').click();
    assert.match(await group.innerText(), /已保存第 1–100 行/);
    assert.match(await group.innerText(), /101–160 行本次未返回/);
    assert.match(await group.innerText(), /retry_limit = 3/);
    await group.getByRole('button',{name:'查看已保存原文'}).click();
    assert.match(await p.locator('#modal').innerText(), /E104/);
    assert.doesNotMatch(await p.locator('#modal').innerText(), /RETRY_OK/);
    await act('close');
    await choose('tab','context');
    assert.equal(await p.locator('.seg-entry').count(),1);
    assert.match(await p.locator('.seg-entry').innerText(),/3 条记录/);
  });
  await test('大输出 · 原文回查只取指定行，续读仍从下一页开始，两次结果均可单独核对', async ({p,act,chat,settle})=>{
    await openLogExample(p);
    await chat('继续排查');
    await settle();
    const group = p.locator('.chat-body .tool-group');
    await group.first().locator('summary').click();
    await act('saved-output',group.first());
    const line = p.getByLabel('回查行号');
    await line.fill('101');
    await act('recall-line');
    assert.ok(await line.isVisible());
    await line.fill('30');
    await act('recall-line');
    const draft = p.locator('#draft');
    assert.match(await draft.inputValue(),/回查.*结果 1.*第 30 行/);
    assert.equal(await group.count(),1);
    await draft.press('Enter');
    await settle();
    await act('earlier');
    assert.equal(await group.count(),2);
    const returned = group.last().locator('.tool-item');
    assert.match(await returned.textContent(),/读取上下文.*030 .*E104/);
    assert.doesNotMatch(await returned.textContent(),/031 .*GET|RETRY_OK/);
    await act('request-view',p.locator('.message.agent').last());
    const first = p.locator('#modal .tool-group').first();
    await first.locator('summary').click();
    assert.doesNotMatch(await first.innerText(),/E104/);
    await act('saved-output',first);
    await p.getByRole('button',{name:'从第 101 行续读'}).click();
    assert.match(await draft.inputValue(),/续读.*结果 1.*第 101 行/);
    await draft.press('Enter');
    await settle();
    assert.equal(await group.count(),3);
    assert.match(await returned.textContent(),/第 101–160 行/);
    assert.match(await returned.textContent(),/132 .*RETRY_OK/);
    assert.doesNotMatch(await returned.textContent(),/E104/);
    await p.reload();
    await act('earlier');
    assert.doesNotMatch(await group.first().textContent(),/RETRY_OK/);
    await act('search');
    await p.locator('#query').fill('RETRY_OK');
    assert.equal(await p.locator('#matches .entry').count(),1);
  });
  await test('大输出 · 连接失败后继续尚未执行的回查，后续中断不重读', async ({p,act,chat,settle})=>{
    await openLogExample(p);
    await act('model');
    await p.getByText('原型验证条件').click();
    await p.locator('#request-test').selectOption('连接失败');
    await act('set-model');
    const group = p.locator('.chat-body .tool-group').first();
    await group.locator('summary').click();
    await act('saved-output',group);
    await p.getByLabel('回查行号').fill('30');
    await act('recall-line');
    await p.locator('#draft').press('Enter');
    assert.match(await p.locator('.pending').innerText(),/连接失败/);
    await p.reload();
    await act('continue');
    await settle();
    const last = p.locator('.message.agent').last();
    assert.match(await last.textContent(),/030 .*E104/);
    await chat('分析原因');
    await act('stop');
    await act('continue');
    await settle();
    assert.equal(await last.locator('.tool-group').count(),0);
  });
  await test('大输出 · 阅读不覆盖草稿或补取未读日志，压缩后重开仍能从出处回查', async ({p,act,compress,settle})=>{
    await openLogExample(p);
    const draft = p.locator('#draft');
    await draft.fill('正在核对的草稿');
    await p.locator('.chat-body .tool-group summary').click();
    await act('saved-output');
    assert.equal(await p.locator('#modal [data-act="recall-line"]').count(),0);
    await act('close');
    assert.equal(await draft.inputValue(),'正在核对的草稿');
    await draft.fill('');
    await act('search');
    await p.locator('#query').fill('RETRY_OK');
    assert.equal(await p.locator('#matches .entry').count(),0);
    await act('close');
    await compress(0,0);
    await p.reload();
    await act('source');
    await p.locator('#modal .tool-group summary').click();
    await act('saved-output',p.locator('#modal'));
    await p.getByLabel('回查行号').fill('30');
    await act('recall-line');
    await draft.press('Enter');
    await settle();
    assert.match(await p.locator('.chat-body .tool-group').textContent(),/030 .*E104/);
  });
  await test('工具省略 · 只省略本分支用过的长结果，历史、短配置和旧请求仍保持原样', async ({p,act,branch,chat,settle})=>{
    await openLogExample(p);
    await chat('继续排查');
    await settle();
    const inputs = p.locator('[data-act="request-view"]');
    await inputs.last().click();
    const tools = p.locator('#modal .tool-group');
    await tools.locator('summary').click();
    assert.match(await tools.innerText(),/结果 1[\s\S]*第 1–100 行已省略[\s\S]*101 行/);
    assert.doesNotMatch(await tools.textContent(),/E104/);
    assert.match(await tools.innerText(),/retry_limit = 3/);
    await act('close');
    await inputs.first().click();
    await tools.locator('summary').click();
    assert.match(await tools.innerText(),/E104/);
    assert.doesNotMatch(await tools.innerText(),/已省略/);
    await act('close');
    const history = p.locator('.chat-body .tool-group').first();
    await history.locator('summary').click();
    assert.match(await history.innerText(),/本分支已省略/);
    assert.match(await history.innerText(),/E104/);
    await act('versions');
    assert.equal(await p.locator('#modal [data-act="past"]').count(),0);
    await act('close');
    await branch('独立复核');
    await history.locator('summary').click();
    assert.doesNotMatch(await history.innerText(),/已省略/);
    await chat('复核同一页');
    await inputs.last().click();
    await tools.locator('summary').click();
    assert.match(await tools.innerText(),/E104/);
  });
  await test('工具省略 · 从当前同一段和旧分叉出处继承不同输入，更换模型不恢复旧页', async ({p,act,fork,branch,chat,settle})=>{
    await openLogExample(p);
    await fork('省略前留存');
    await branch('日志排查');
    await chat('继续排查');
    await settle();
    await fork('沿当前分叉',1);
    async function checkLog(hidden) {
      await changeWindow(p,act,'m2');
      await chat('核对输入');
      await act('request-view',p.locator('.message.agent').last());
      const tools = p.locator('#modal .tool-group').first();
      assert.equal((await tools.textContent()).includes('E104'),!hidden);
      assert.equal((await tools.textContent()).includes('已省略'),hidden);
      await act('close');
    }
    await checkLog(true);
    await branch('省略前留存');
    await act('details');
    await act('tree-origin');
    await act('origin-context');
    await fork('沿旧出处分叉');
    await checkLog(false);
  });
  async function smallWindow(p) {
    await p.goto(url + '?example=auto-compress');
    await p.clock.pauseAt(new Date(await p.evaluate(() => Date.now() + 500)));
  }
  async function changeWindow(p, act, model) {
    await act('model');
    await p.locator('#branch-model').selectOption(model);
    await act('set-model');
  }
  await test('自动压缩 · 排队原文、近期工具、摘要出处和下一轮请求', async ({p,act,chat,choose,snapshot}) => {
    await smallWindow(p);
    const original = await snapshot();
    await chat('继续分析');
    assert.match(await p.locator('.pending').first().innerText(), /自动压缩|排队/);
    assert.equal(await p.getByText(/正在自动压缩/).count(),1);
    await chat('不要改公共接口');
    const during = await snapshot();
    assert.deepEqual(during.path, original.path);
    assert.deepEqual(during.queue, ['继续分析','不要改公共接口']);
    assert.equal(during.pending,1);
    await p.clock.fastForward(2300);
    const after = await snapshot(), [summary] = after.turns[0];
    assert.equal(after.versions,1);
    assert.equal(summary.automatic,true);
    assert.deepEqual(summary.refs.path,original.path);
    assert.deepEqual(summary.refs.ids,original.path.slice(0,2));
    assert.deepEqual(after.turns[1],original.turns[2]);
    assert.deepEqual(after.turns[2].slice(0,-1).map(r=>r.body),during.queue);
    assert.deepEqual(after.turns[2].at(-1).requestView.items,after.turns.flat().slice(0,-1).map(r=>r.id));
    assert.deepEqual(after.queue,[]);
    await act('earlier');
    await choose('source',summary.id);
    await act('open-ref');
    assert.deepEqual(await p.evaluate(()=>pathNow()),original.path);
  });
  await test('自动压缩 · 撤回唯一任务、换模型后不提交旧摘要', async ({p,act,chat,snapshot}) => {
    await smallWindow(p);
    const before = await snapshot();
    await chat('撤回这一项');
    await act('cancel-q');
    await p.clock.fastForward(2400);
    assert.deepEqual(await snapshot(),before);
    await chat('改用较大窗口');
    assert.equal((await snapshot()).pending,1);
    await changeWindow(p,act,'m2');
    await p.clock.fastForward(2400);
    const after = await snapshot();
    assert.equal(after.versions,0);
    assert.equal(after.state,'run');
    assert.deepEqual(after.path.slice(0,-1),before.path);
    assert.equal(after.turns.at(-1)[0].body,'改用较大窗口');
  });
  await test('撤回较长的唯一任务后马上改发短消息，按新任务选择压缩范围', async ({p,act,chat,snapshot}) => {
    await smallWindow(p);
    const before = await snapshot();
    await chat('长'.repeat(120));
    await p.clock.fastForward(1500);
    await act('cancel-q');
    assert.deepEqual(await snapshot(),before);
    await chat('改成小任务');
    await p.clock.fastForward(900);
    assert.equal((await snapshot()).versions,0);
    await p.clock.fastForward(1500);
    const after = await snapshot();
    assert.equal(after.versions,1);
    assert.deepEqual(after.turns[0][0].refs.ids,before.path.slice(0,2));
    assert.deepEqual(after.turns[1],before.turns[2]);
    assert.equal(after.turns.at(-1)[0].body,'改成小任务');
  });
  await test('自动压缩 · 手动压缩先完成且腾出足够空间，不重复替换', async ({p,chat,snapshot,compress}) => {
    await smallWindow(p);
    const before = await snapshot();
    await chat('继续分析');
    assert.equal((await snapshot()).pending,1);
    await compress(0,0);
    await p.clock.fastForward(2400);
    const after = await snapshot();
    assert.equal(after.versions,1);
    assert.equal(after.pending,0);
    assert.ok(!after.turns[0][0].automatic);
    assert.deepEqual(after.turns[0][0].refs.ids,before.path.slice(0,1));
    assert.equal(after.turns.at(-1)[0].body,'继续分析');
  });
  await test('主动省略 · 抢在自动摘要提交前替换，原队列只处理一次', async ({p,act,chat,snapshot})=>{
    await smallWindow(p);
    await chat('排队中');
    assert.equal(await p.getByText(/正在自动压缩/).count(),1);
    await omit(p,act,0,1);
    await p.clock.fastForward(2400);
    const after = await snapshot();
    assert.equal(after.versions,1);
    assert.equal(after.turns[0][0].role,'omission');
    assert.equal(after.turns.flat().filter(r=>r.body==='排队中').length,1);
  });
  await test('自动压缩 · 停止和重开不补做，显式恢复只处理一次', async ({p,act,chat,snapshot}) => {
    await smallWindow(p);
    const before = await snapshot();
    await chat('稍后处理');
    await act('stop');
    await p.clock.fastForward(2400);
    assert.equal((await snapshot()).state,'stop');
    await act('drain');
    assert.equal((await snapshot()).pending,1);
    await p.reload();
    await p.clock.fastForward(2400);
    const reopened = await snapshot();
    assert.deepEqual(reopened.path,before.path);
    assert.deepEqual(reopened.queue,['稍后处理']);
    assert.equal(reopened.pending,0);
    await act('drain');
    await p.clock.fastForward(2400);
    const after = await snapshot();
    assert.equal(after.versions,1);
    assert.equal(after.turns.flat().filter(r=>r.body==='稍后处理').length,1);
  });
  await test('自动压缩 · 生成中队列增长导致空间不足，撤回后可以恢复', async ({p,act,chat,choose,snapshot}) => {
    await smallWindow(p);
    const before = await snapshot();
    await chat('保留这条');
    await chat('长'.repeat(240));
    await p.clock.fastForward(2400);
    const failed = await snapshot();
    assert.equal(failed.state,'stop');
    assert.equal(failed.versions,0);
    assert.deepEqual(failed.path,before.path);
    assert.equal(failed.queue.length,2);
    assert.match(await p.locator('.pending.error').innerText(),/空间仍不足/);
    await choose('cancel-q',await p.evaluate(()=>bNow().queue[1].id));
    await act('drain');
    await p.clock.fastForward(2400);
    const after = await snapshot();
    assert.equal(after.versions,1);
    assert.equal(after.turns.at(-1)[0].body,'保留这条');
    assert.equal(after.turns.at(-1).length,2);
  });
  await test('自动压缩 · 共享响应结束后只整理有后续任务的分支', async ({p,act,chat,fork,branch,snapshot,settle}) => {
    await smallWindow(p);
    await changeWindow(p,act,'m2');
    await chat('检查');
    const shared = await snapshot();
    await fork('旁观');
    assert.equal((await snapshot()).state,'wait');
    await branch('前端实现');
    await changeWindow(p,act,'m1');
    await chat('继续');
    assert.equal((await snapshot()).pending,0);
    await settle();
    assert.equal((await snapshot()).pending,1);
    await p.clock.fastForward(2400);
    const after = await snapshot();
    assert.equal(after.versions,1);
    assert.equal(after.turns.at(-2).at(-1).id,shared.active);
    await branch('旁观');
    const child = await snapshot();
    assert.equal(child.state,'idle');
    assert.deepEqual(child.path,shared.path);
    assert.equal(child.versions,0);
    assert.equal(child.turns.at(-1).at(-1).id,shared.active);
  });
  await test('只查摘要原文时保留实际出处，不改选共享这条记录的其他分支', async ({p,act,choose,snapshot,compress}) => {
    const initial = await snapshot();
    await compress(0,0);
    const summary = (await snapshot()).turns[0][0];
    await act('return-chat');
    await act('earlier');
    await choose('source',summary.id);
    await act('search-ref');
    await p.locator('#query').fill(initial.turns[0][0].id);
    await act('hit');
    assert.equal(await p.locator('.historybar').count(),1);
    assert.deepEqual(await p.evaluate(()=>pathNow()),initial.path);
    assert.equal((await snapshot()).id,initial.id);
    await act('search');
    await p.locator('#query').fill(initial.turns[0][0].id);
    await p.locator('#scope').selectOption('branch');
    assert.equal(await p.locator('#matches .entry').count(),0);
    await p.locator('#scope').selectOption('range');
    assert.equal(await p.locator('#matches .entry').count(),1);
    await act('hit');
    assert.deepEqual(await p.evaluate(()=>pathNow()),initial.path);
  });
  await test('接收分支停止再继续，同段新增答复不改变消息的首次写入位置', async ({p,act,branch,choose,snapshot,settle}) => {
    await act('direct');
    await p.locator('#target').selectOption({label:'回归验证 · 已停止'});
    await p.locator('#direct-text').fill('请复测分页');
    await act('apply-direct');
    await branch('回归验证');
    await act('drain');
    const received = (await snapshot()).turns.at(-1)[0];
    assert.ok(received.receivePoint);
    await act('stop');
    await act('continue');
    await settle();
    await choose('source',received.id);
    const links = p.locator('#modal [data-act="open-point"]');
    assert.equal(await links.count(),2);
    await links.last().click();
    assert.equal(await p.locator('.historybar').count(),0);
    assert.equal(await p.evaluate(rid => nodePoint(sNow().segments[pathNow().at(-1)],rid),received.id),received.receivePoint);
    assert.equal(await p.evaluate(()=>document.activeElement.id),'rec-' + received.id);
  });
  await test('收发双方都压缩前文后仍能分别回到发送位置和首次写入位置', async ({p,act,branch,choose,snapshot,compress}) => {
    const target = await snapshot();
    const received = target.turns[1][0];
    await compress(0,0);
    await branch('接口约定');
    const sender = await snapshot();
    await compress(0,0);
    for (const [i,base] of [[0,sender],[1,target]]) {
      await branch('前端实现');
      await act('return-chat');
      await choose('source',received.id);
      const links = p.locator('#modal [data-act="open-point"]');
      assert.equal(await links.count(),2);
      await links.nth(i).click();
      assert.equal((await snapshot()).id,base.id);
      assert.deepEqual(await p.evaluate(()=>pathNow()),base.path);
    }
    // The quoted contract was selected BEFORE the sender added the dispatch
    // turn. Searching the quote must not open that longer version or today's.
    await choose('source', received.id);
    await act('search-ref');
    await p.locator('#query').fill(sender.turns[1].at(-1).id);
    await act('hit');
    assert.equal((await snapshot()).id,sender.id);
    assert.deepEqual(await p.evaluate(()=>pathNow()),received.refs.path);
    assert.deepEqual(received.refs.path,sender.path.slice(0,2));
  });
  await test('查询结果本身也被压缩，重开后沿工具结果回到对方原来的背景', async ({p,act,branch,choose,snapshot,compress,settle}) => {
    const draft = p.locator('#draft');
    await draft.fill('请查询 @');
    await p.locator('#composer-list').getByRole('option',{name:/回归验证/}).click();
    await p.keyboard.insertText('的上下文');
    await draft.press('Enter');
    await settle();
    const query = await snapshot();
    const source = query.turns.at(-1).at(-1).tools[0].origin;
    await branch('回归验证');
    const before = await snapshot();
    assert.equal(source.rid,before.turns.at(-1).at(-1).id);
    await compress(0,0);
    const after = await snapshot();
    await branch('前端实现');
    await compress(query.path.length-1,query.path.length-1);
    const summary = (await snapshot()).turns.at(-1)[0];
    await p.reload();
    await choose('source',summary.id);
    await p.locator('#modal .tool-group summary').click();
    await act('query-origin');
    assert.deepEqual(await p.evaluate(()=>pathNow()),before.path);
    assert.deepEqual((await snapshot()).path,after.path);
    assert.deepEqual((await snapshot()).queue,before.queue);
  });
  await test('本分支的查询止于本轮输入，压缩前文后仍能按查询出处找回原输入', async ({p,act,chat,snapshot,compress,settle}) => {
    const draft = p.locator('#draft');
    await draft.fill('请查询 @');
    await p.locator('#composer-list').getByRole('option',{name:/前端实现/}).click();
    await p.keyboard.insertText('的上下文');
    await draft.press('Enter');
    await settle();
    const before = await snapshot();
    const [question, reply] = before.turns.at(-1);
    assert.equal(reply.tools[0].origin.rid,question.id);
    assert.equal(reply.requestView.items.at(-1),question.id);
    await compress(0,0);
    await chat('复核那次查询');
    await settle();
    const now = await snapshot();
    await act('request-view',p.locator('.message.agent').last());
    const shown = await p.locator('#modal .refbox > b > code').allTextContents();
    assert.deepEqual(shown,now.turns.at(-1).at(-1).requestView.items);
    assert.ok(shown.includes(reply.id) && shown.includes(question.id));
    await p.locator('#modal .tool-group').filter({hasText:'查询分支上下文'}).locator('summary').click();
    await act('query-origin',p.locator('#modal'));
    const restored = await p.evaluate(()=>pathNow().flatMap(id=>sNow().segments[id].records));
    assert.deepEqual(restored,reply.requestView.items);
    assert.deepEqual((await snapshot()).path,now.path);
  });
  await test('确认压缩前在另一窗口继续同一段，保留原位置并计入新增答复', async ({p,branch,context,act,snapshot,settle}) => {
    await branch('回归验证');
    const before = await snapshot();
    await act('compress');
    const other = await context.newPage();
    await other.goto(url);
    if (await other.evaluate(() => bNow().name !== '回归验证'))
      await other.locator('.branch-link').filter({hasText:'回归验证'}).click();
    await other.locator('[data-act="continue"]:visible').first().click();
    await p.waitForFunction(() => !!bNow().active);
    const running = await snapshot();
    const selected = running.turns.at(-1).map(r => r.id);
    assert.deepEqual(selected,[...before.turns.at(-1).map(r => r.id), running.active]);
    assert.ok((await p.locator('#range-preview').innerText()).includes('共 ' + selected.length + ' 条记录'));
    await act('apply-range');
    await p.waitForFunction(() => bNow().pending.length === 1);
    await settle();
    await p.waitForFunction(() => !bNow().pending.length);
    const summary = (await snapshot()).turns.at(-1)[0];
    assert.equal(summary.role,'summary');
    assert.deepEqual(await p.evaluate(refs => refs.ids.flatMap(id => sNow().segments[id].records),summary.refs),selected);
    assert.equal(summary.refs.records,undefined);
  });
  await test('另一窗口压缩后，搜索框中的旧选区与分支当前范围分别查询', async ({p,context,act,snapshot}) => {
    const before = await snapshot();
    await act('search');
    await p.locator('#scope').selectOption('range');
    const other = await context.newPage();
    await other.goto(url);
    await other.locator('[data-act="tab"][data-id="context"]').click();
    await other.locator('[data-act="compress"]').click();
    await other.locator('#range-from').selectOption({index:0});
    await other.locator('#range-to').selectOption({index:0});
    await other.locator('[data-act="apply-range"]').click();
    await p.waitForFunction(() => bNow().versions.length === 1);
    const after = await snapshot();
    await p.locator('#query').fill(before.turns[0][0].id);
    assert.equal(await p.locator('#matches .entry').count(),1);
    await p.locator('#scope').selectOption('branch');
    assert.equal(await p.locator('#matches .entry').count(),0);
    await p.locator('#scope').selectOption('range');
    await act('hit');
    await p.locator('.historybar').waitFor();
    assert.deepEqual(await p.evaluate(() => pathNow()),before.path);
    assert.deepEqual((await snapshot()).path,after.path);
  });
  await test('只搜索消息引用的单条工具记录，沿查询出处定位到选取时的非末段', async ({p,act,branch,snapshot,choose}) => {
    await p.locator('.navitem').filter({hasText:'接口错误处理'}).click();
    await branch('重试验证');
    const sent = (await snapshot()).turns.flat().find(r => r.sender && r.refs?.records);
    await act('earlier');
    await choose('source',sent.id);
    await act('search-ref');
    for (const query of ['定位失败原因','已从检查完成的位置']) {
      await p.locator('#query').fill(query);
      assert.equal(await p.locator('#matches .entry').count(),0);
    }
    await p.locator('#query').fill('E104');
    assert.deepEqual(await p.locator('#matches .entry code').allTextContents(),sent.refs.records);
    await act('close');
    await p.locator('.tool-group').filter({hasText:'检索历史'}).locator('summary').click();
    await act('query-origin');
    await p.locator('.historybar').waitFor();
    assert.equal((await snapshot()).id,sent.sender);
    assert.deepEqual(await p.evaluate(() => pathNow()),sent.refs.path);
    assert.notEqual(sent.refs.ids[0],sent.refs.path.at(-1));
    assert.equal(await p.evaluate(() => document.activeElement.id),'rec-' + sent.refs.records[0]);
  });
  await test('用旧位置检索只命中原路径，结果显示完整记录编号', async ({p,act,snapshot,compress}) => {
    const before = await snapshot();
    const point = await p.evaluate(() => tailPoint(sNow(),bNow().path));
    await compress(0,0);
    await act('search');
    await p.locator('#query').fill(point);
    assert.deepEqual(await p.locator('#matches mark').allTextContents(),[before.turns.at(-1).at(-1).id]);
    await act('hit');
    await p.locator('.historybar').waitFor();
    assert.deepEqual(await p.evaluate(() => pathNow()),before.path);
  });
  await test('停止发起分支立即中断共享响应，等待方完成自己的压缩和队列', async ({
    p,
    act,
    chat,
    snapshot,
    fork,
    settle,
    branch,
    compress,
  }) => {
    await chat('整理下一轮验证');
    const before = await snapshot();
    await chat('仅原分支的追加消息');
    await fork('共享响应', undefined, '新分支任务');
    let child = await snapshot();
    assert.equal(child.active, before.active);
    assert.equal(child.state, 'wait');
    assert.deepEqual(child.queue, ['新分支任务']);
    await compress(child.path.length - 1, child.path.length - 1);
    assert.equal((await snapshot()).pending, 1);
    await branch('前端实现');
    await act('stop');
    assert.equal((await snapshot()).state, 'stop');
    assert.equal(await p.locator('.chat-body .message.agent .pill.stop').count(), 1);
    await branch('共享响应');
    assert.equal((await snapshot()).state, 'run');
    assert.equal(await p.locator('.queue .pending').count(), 0);
    await settle();
    child = await snapshot();
    assert.equal(child.pending, 0);
    assert.equal(child.turns.at(-2)[0].role, 'summary');
    assert.equal(child.turns.at(-1)[0].body, '新分支任务');
    await branch('前端实现');
    assert.equal((await snapshot()).state, 'stop');
    assert.deepEqual((await snapshot()).queue, ['仅原分支的追加消息']);
  });
  await test('排队取消、批量写入、停止取消待生效摘要和投递', async ({
    p,
    act,
    chat,
    settle,
    snapshot,
    compress,
    choose,
    branch,
  }) => {
    await chat('先执行');
    await chat('补充一');
    await chat('补充二');
    await act('cancel-q');
    const a = await snapshot();
    assert.deepEqual(a.queue, ['补充二']);
    await chat('补充三');
    await settle();
    let b = await snapshot();
    assert.deepEqual(
      b.turns
        .at(-1)
        .slice(0, 2)
        .map((r) => r.body),
      ['补充二', '补充三'],
    );
    await compress(b.path.length - 1, b.path.length - 1);
    await choose('tab', 'context');
    await act('summary-send');
    await p.locator('#target').selectOption({ label: '回归验证 · 已停止' });
    await act('apply-range');
    assert.equal((await snapshot()).pending, 2);
    await act('stop');
    assert.equal((await snapshot()).pending, 0);
    await settle();
    await branch('回归验证');
    assert.equal((await snapshot()).queue.length, 0);
  });
  await test('摘要失败、保留原文、取消与重试', async ({ p, act, snapshot, compress }) => {
    const a = await snapshot();
    await compress(1, 1, true);
    assert.deepEqual((await snapshot()).path, a.path);
    assert.ok(await p.locator('.pending').innerText());
    await act('cancel-job');
    assert.deepEqual((await snapshot()).path, a.path);
    await compress(1, 1, true);
    await act('retry-job');
    assert.equal((await snapshot()).turns[1][0].role, 'summary');
  });
  for (const decision of ['retry-job', 'cancel-job']) {
    await test('先压后段再压前段 · ' + decision, async ({p, compress, act, snapshot, chat}) => {
      const original = await snapshot();
      await compress(1, 1, true);
      await compress(0, 0);
      await chat('等两次压缩都处理完');
      assert.match(await p.locator('.queue').innerText(), /等待前一项压缩/);
      const waiting = await snapshot();
      assert.equal(waiting.pending, 2);
      assert.deepEqual(waiting.queue, ['等两次压缩都处理完']);
      assert.deepEqual(waiting.path, original.path);
      await act(decision);
      const after = await snapshot();
      assert.equal(after.pending, 0);
      assert.equal(after.versions, decision === 'retry-job' ? 2 : 1);
      assert.deepEqual(after.queue, []);
      const first = after.turns[0][0];
      assert.equal(first.role, 'summary');
      const later = after.turns[1][0];
      if (decision === 'retry-job') {
        assert.equal(later.role, 'summary');
        assert.notEqual(first.refs.path[1], original.path[1]);
      } else {
        assert.equal(later.id, original.turns[1][0].id);
        assert.deepEqual(first.refs.path, original.path);
      }
      assert.equal(after.turns.at(-1)[0].body, '等两次压缩都处理完');
      assert.deepEqual(after.turns.at(-1)[1].requestView.items,
        after.turns.flat().slice(0, -1).map(r => r.id));
    });
  }
  await test('先压前段使已确认的后一选区失效，重选后再放行', async ({p, compress, act, snapshot, chat}) => {
    await compress(0, 0, true);
    await compress(1, 1);
    await chat('核对重选后收到的消息');
    await act('retry-job');
    assert.equal((await snapshot()).versions, 1);
    assert.match(await p.locator('.queue').innerText(), /选区已失效/);
    assert.equal((await snapshot()).queue.length, 1);
    await act('reselect-job');
    await p.locator('#range-from').selectOption({index:1});
    await p.locator('#range-to').selectOption({index:1});
    await act('apply-range');
    const after = await snapshot();
    assert.equal(after.versions, 2);
    assert.equal(after.pending, 0);
    assert.equal(after.queue.length, 0);
  });
  await test('等待共享响应时压缩已结束的早期段，先等结果再处理队列', async ({
    chat, fork, compress, snapshot, settle, branch,
  }) => {
    await chat('执行共享检查');
    const source = await snapshot();
    await fork('共享后压缩', undefined, '收到结果再复核');
    await compress(0, 0);
    const before = await snapshot();
    assert.equal(before.pending, 1);
    assert.equal(before.versions, 0);
    assert.deepEqual(before.queue, ['收到结果再复核']);
    await settle();
    const after = await snapshot();
    assert.equal(after.pending, 0);
    assert.deepEqual(after.turns[0][0].refs.path, source.path);
    assert.equal(after.turns.at(-2).at(-1).id, source.active);
    assert.equal(after.turns.at(-2).at(-1).live, false);
    assert.equal(after.turns.at(-1)[0].body, '收到结果再复核');
    await branch('前端实现');
    assert.deepEqual((await snapshot()).path, source.path);
  });
  async function delayFirstOutput(p, act) {
    await act('model');
    await p.getByText('原型验证条件').click();
    await p.locator('#request-test').selectOption('before');
    await act('set-model');
  }
  async function delayedFirst(p, act, chat) {
    await delayFirstOutput(p, act);
    await chat('仅选取这条输入');
  }
  await test('从摘要继续时，首个输出前仍以摘要为段末，中止也不留下空段', async ({p,act,branch,choose}) => {
    await branch('回归验证');
    await act('compress');
    await act('apply-range');
    const count = await p.locator('.seg-entry').count();
    assert.match(await p.locator('.seg-entry').last().innerText(), /压缩摘要/);
    await act('return-chat');
    await delayFirstOutput(p,act);
    await act('continue');
    await act('fork');
    assert.match(await p.locator('#fork-preview').innerText(), new RegExp('第 ' + count + ' 段.*1 条记录'));
    await act('close');
    await act('stop');
    await p.clock.fastForward(2800);
    await choose('tab','context');
    assert.equal(await p.locator('.seg-entry').count(), count);
    assert.match(await p.locator('.seg-entry').last().innerText(), /压缩摘要/);
  });
  await test('等待首个响应时的搜索命中，答复出现后仍能从当时的位置分叉', async ({p,act,chat,fork,snapshot}) => {
    await delayedFirst(p,act,chat);
    const selected = await snapshot();
    await act('search');
    await p.locator('#query').fill(selected.turns.at(-1)[0].id);
    await p.clock.fastForward(2800);
    assert.ok((await snapshot()).active);
    await act('hit');
    assert.equal(await p.locator('.historybar').count(),1);
    await fork('核对搜索时的上下文');
    const child = await snapshot();
    assert.deepEqual(child.turns,selected.turns);
    assert.equal(child.state,'idle');
  });
  await test('主动省略 · 首个响应前确认只替换提问，标明被替换的记录范围', async ({p,act,chat,settle,choose})=>{
    await delayedFirst(p,act,chat);
    await act('compress');
    await p.getByRole('radio',{name:'主动省略'}).check();
    await act('apply-range');
    await p.clock.fastForward(2700);
    await settle();
    await choose('tab','chat');
    const hint = p.locator('.message.omission');
    assert.match(await hint.innerText(),/原第 \d+ 段第 1 条/);
    assert.match(await p.locator('.message.agent').last().innerText(),/已在/);
    await act('source',hint);
    assert.match(await p.locator('#modal').innerText(),/仅选取这条输入/);
    assert.doesNotMatch(await p.locator('#modal').innerText(),/已在/);
  });
  await test('首个响应出现前确认压缩，替换后新增答复仍在', async ({p, act, snapshot, chat}) => {
    await delayedFirst(p, act, chat);
    await act('compress');
    await act('apply-range');
    assert.equal((await snapshot()).pending, 1);
    await p.clock.fastForward(2700);
    const live = await snapshot();
    assert.ok(live.active);
    assert.equal(live.versions, 0);
    await p.clock.fastForward(4800);
    const after = await snapshot();
    assert.equal(after.versions, 1);
    assert.equal(after.turns.at(-1)[0].id, live.active);
    assert.equal(after.turns.at(-1)[0].live, false);
    assert.deepEqual(after.turns.at(-2)[0].refs.records, [live.turns.at(-1)[0].id]);
    assert.equal(after.turns.at(-2)[0].body, '仅选取这条输入。');
  });
  await test('等待首个响应时选段发送，确认前新增的答复不改变来源', async ({p, act, choose, chat, snapshot, branch}) => {
    await delayedFirst(p, act, chat);
    await choose('tab', 'context');
    await act('summary-send');
    await p.locator('#target').selectOption({label:'回归验证 · 已停止'});
    await p.clock.fastForward(2700);
    const source = await snapshot();
    assert.ok(source.active);
    assert.match(await p.locator('#range-preview').innerText(), /共 1 条记录/);
    await act('apply-range');
    await branch('回归验证');
    assert.deepEqual((await snapshot()).queue, ['仅选取这条输入。']);
    await act('drain');
    const message = (await snapshot()).turns.at(-1)[0];
    assert.equal(message.role, 'branch');
    assert.equal(message.sendPoint, source.path.at(-1) + '/' + source.active);
    await choose('source', message.id);
    assert.doesNotMatch(await p.locator('#modal').innerText(), /正在整理|响应进行中/);
    await act('search-ref');
    const selectedPoint = source.path.at(-1) + '/' + source.turns.at(-1)[0].id;
    await p.locator('#query').fill(selectedPoint);
    assert.equal(await p.locator('#matches .entry').count(), 1);
    await p.locator('#query').fill(message.sendPoint);
    assert.equal(await p.locator('#matches .entry').count(), 0);
    await act('close');
    await choose('source', message.id);
    await act('open-ref');
    assert.match(await p.locator('.seg-entry').last().innerText(), /1 条记录/);
  });
  await test('普通提问、分支内回答、重开和中断恢复', async ({ p, act, snapshot, chat, branch, settle }) => {
    await branch('需求梳理');
    assert.match(await p.locator('.chat-body').innerText(), /离线和超时吗/);
    await chat('同时覆盖离线和超时。');
    await chat('补充重试测试');
    let n = (await snapshot()).path.length;
    await p.reload();
    assert.equal((await snapshot()).state, 'idle');
    assert.equal((await snapshot()).queue.length, 1);
    await act('continue');
    await settle();
    await settle();
    const all = (await snapshot()).turns.flat();
    assert.equal(all.filter((r) => r.body === '同时覆盖离线和超时。').length, 1);
    assert.equal(all.filter((r) => r.body === '补充重试测试').length, 1);
    assert.ok((await snapshot()).path.length >= n);
  });
  await test('工作区、连接、默认模型、技能与会话生命周期', async ({ p, act, snapshot, chat }) => {
    await act('workspace');
    await p.locator('#new-dir').fill('~/demo/report');
    await act('add-workspace');
    assert.ok(await p.locator('.start-workspace #draft').isVisible());
    assert.equal(await p.locator('.current-project .session-row').count(),0);
    await act('settings');
    await p.locator('.settings-category[data-id=models]').click();
    await act('add-model');
    await p.locator('#provider').fill('实验连接');
    await p.locator('#endpoint').fill('http://localhost:8080/v1');
    await p.locator('#auth-mode').selectOption('none');
    await p.locator('#model-title').fill('review-model');
    await act('save-connection');
    assert.equal(await p.locator('#project-default').count(), 0);
    await p.locator('#global-default').selectOption('m2');
    await act('close');
    assert.equal(await p.locator('#start-model').inputValue(),'m2');
    await act('project-settings', p.locator('.current-project'));
    await p.locator('#project-default').selectOption({ label: 'review-model' });
    await act('save-project-settings');
    assert.match(await p.locator('#start-model option:checked').innerText(), /review-model/);
    await p.locator('#draft').fill('/');
    await p.getByRole('option',{name:/code-review/}).click();
    await chat('检查结果');
    assert.equal((await snapshot()).turns[0][0].skill, 'code-review');
    assert.equal(await p.locator('.crumb h1').innerText(),'检查结果');
    assert.match(await p.locator('.composer').innerText(), /review-model/);
    await act('session-menu');
    await act('rename-session');
    await p.locator('#edit-name').fill('已改名');
    await act('save-session-name');
    await act('session-menu');
    await act('archive-session');
    assert.ok(await p.locator('.start-workspace #draft').isVisible());
    await p.locator('#session-filter').fill('已改名');
    assert.equal(await p.locator('.session-row').count(),0);
    await p.locator('#session-filter').fill('');
    await act('settings');
    await p.getByRole('button',{name:'已归档会话',exact:true}).click();
    await p.locator('.archive-open').filter({hasText:'已改名'}).click();
    assert.equal(await p.locator('#draft').count(),0);
    await p.getByRole('button',{name:'返回已归档会话'}).click();
    await act('restore-session');
    await act('close');
    await act('continue');
    await act('session-menu');
    await act('delete-dialog');
    assert.match(await p.locator('#modal').innerText(), /先停止/);
    await act('delete-session');
    assert.equal(await p.locator('.branch-heading').count(), 0);
    assert.ok(await p.locator('.start-workspace #draft').isVisible());
  });
  await test('故障与修复入口、四项工具结果、节点级历史来源', async ({
    p,
    act,
    branch,
    snapshot,
    chat,
    choose,
  }) => {
    await act('model');
    await p.getByText('原型验证条件').click();
    await p.locator('#request-test').selectOption('模型不可用');
    await act('set-model');
    await chat('试运行');
    assert.match(await p.locator('.pending').innerText(), /模型不可用/);
    await act('model');
    await act('set-model');
    await act('continue');
    assert.equal((await snapshot()).state, 'run');
    await p.locator('.navitem').filter({ hasText: '接口错误处理' }).click();
    await act('earlier');
    await p.locator('.chat-body details').evaluateAll((ds) => ds.forEach((d) => (d.open = true)));
    assert.match(await p.locator('.chat-body').innerText(), /结果未知/);
    assert.match(await p.locator('.chat-body').innerText(), /确定未执行/);
    await branch('重试验证');
    await act('source', p.locator('.chat-body'));
    assert.match(await p.locator('#modal').innerText(), /1 条记录/);
    assert.match(await p.locator('#modal').innerText(), /压缩上下文/);
    assert.match(await p.locator('#modal .tool-group').textContent(), /本批唯一调用.*结果已写回原响应/);
    await act('search-ref');
    await p.locator('#query').fill('压缩上下文');
    assert.ok((await p.locator('#matches .entry').count()) > 0);
  });
  await test(
    '窄屏导航、详情、键盘退出和设计系统',
    async ({ p, act }) => {
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await act('details');
      assert.match(await p.locator('#modal').innerText(), /分支操作 · 前端实现/);
      await p.keyboard.press('Escape');
      await act('toggle-nav');
      assert.ok(await p.locator('#session-filter').isVisible());
      await p.goto(new URL('design-system.html', url).href);
      assert.equal(await p.locator('.sw').count(), 6);
      await p.getByText('分支目录预览', { exact: true }).click();
      assert.match(p.url(), /variant=C/);
      await p.locator('#relations .tree-link').first().waitFor();
      await p.keyboard.press('Escape');
      assert.equal(await p.locator('#relations').count(),0);
      await p.locator('aside.nav').waitFor({state:'hidden'});
      await act('next-variant');
      assert.match(p.url(), /variant=A/);
    },
    { viewport: { width: 390, height: 844 } },
  );
  await test('窗口独立焦点、共享历史和选区失效保护', async ({ p, context, act, compress, snapshot }) => {
    const second = await context.newPage();
    await second.goto(url);
    await second.waitForSelector('.branch-heading');
    await act('compress');
    await p.locator('#range-from').selectOption({ index: 0 });
    await p.locator('#range-to').selectOption({ index: 0 });
    await second.locator('[data-act="tab"][data-id="context"]').click();
    await second.locator('[data-act="compress"]').click();
    await second.locator('#range-from').selectOption({ index: 0 });
    await second.locator('#range-to').selectOption({ index: 0 });
    await second.locator('[data-act="apply-range"]').click();
    await p.waitForFunction(() => bNow().versions.length === 1);
    await act('apply-range');
    await p.waitForFunction(() => document.querySelector('#toast').textContent.includes('失效'));
    await second.locator('.branch-link').filter({ hasText: '回归验证' }).click();
    await second.waitForFunction(() => bNow().name === '回归验证');
    assert.equal((await snapshot()).name, '前端实现');
    await second.close();
  });
  await test('生成摘要期间停止与失败后的队列放行', async ({ p, act, chat, snapshot, settle, branch }) => {
    await chat('进行中的任务');
    await chat('等待边界');
    await act('compress');
    await p.locator('#range-from').selectOption({ index: 0 });
    await p.locator('#range-to').selectOption({ index: 0 });
    await p.getByText('原型验证条件').click();
    await p.locator('#slow-summary').check();
    await p.locator('#fail-cap').check();
    await act('apply-range');
    await settle();
    assert.equal((await snapshot()).queue.length, 1);
    assert.match(await p.locator('.pending').last().innerText(), /正在生成摘要/);
    await p.clock.fastForward(6100);
    assert.match(await p.locator('.pending').last().innerText(), /容量不足/);
    await act('cancel-job');
    assert.equal((await snapshot()).queue.length, 0);
    await act('summary-send');
    await p.locator('#target').selectOption({ label: '回归验证 · 已停止' });
    await p.locator('#range-from').selectOption({ index: 0 });
    await p.locator('#range-to').selectOption({ index: 0 });
    await p.getByText('原型验证条件').click();
    await p.locator('#slow-summary').check();
    await act('apply-range');
    await act('stop');
    await p.clock.fastForward(6500);
    await branch('回归验证');
    assert.equal((await snapshot()).queue.length, 0);
  });
  await test('连续分叉后恢复队列仍等原响应，停发起方只放行未停止的等待方', async ({p,act,chat,fork,branch,settle}) => {
    await chat('原分支任务');
    await fork('观察分支');
    await fork('复核分支', undefined, '第一条任务');
    await chat('第二条任务');
    assert.match(await p.locator('.queue').innerText(), /前端实现/);
    await act('stop');
    await p.getByRole('button',{name:'恢复处理队列'}).click();
    assert.match(await p.locator('.branch-heading').innerText(),/等待共享响应/);
    assert.equal(await p.locator('.queue [data-act="cancel-q"]').count(),2);
    await branch('观察分支');
    await act('stop');
    await branch('前端实现');
    assert.match(await p.locator('[data-act="stop"]').getAttribute('title'), /中止共享执行/);
    await act('stop');
    await branch('复核分支');
    assert.match(await p.locator('.branch-heading').innerText(),/执行中/);
    await settle();
    const messages = p.locator('.message.user .bubble');
    assert.deepEqual((await messages.allTextContents()).slice(-2), ['第一条任务','第二条任务']);
    await branch('观察分支');
    assert.match(await p.locator('.branch-heading').innerText(),/已停止/);
    await p.getByRole('button',{name:'恢复分支',exact:true}).click();
    assert.match(await p.locator('.branch-heading').innerText(),/空闲/);
    assert.equal(await p.locator('.message .pill.stop').count(),1);
  });
  await test('按自身中断、暂停队列和单纯等待提供对应的恢复操作', async ({p,act,chat,fork,branch})=>{
    const controls = () => p.getByRole('button',{name:/^(继续|恢复处理队列|恢复分支)$/}).allTextContents();
    await startCompression(p,act,chat);
    await fork('等待复核',undefined,'只在队列里');
    await act('stop');
    assert.deepEqual(await controls(), ['恢复处理队列']);
    await act('cancel-q');
    assert.deepEqual(await controls(), ['恢复分支']);
    await p.getByRole('button',{name:'恢复分支',exact:true}).click();
    assert.match(await p.locator('.branch-heading').innerText(),/等待共享响应/);
    await chat('等待的新任务');
    await act('stop');
    await branch('前端实现');
    await act('stop');
    assert.deepEqual(await controls(), ['继续']);
    await chat('发起方补充任务');
    assert.deepEqual(await controls(), ['恢复处理队列','继续']);
    await act('continue');
    assert.match(await p.locator('.queue').innerText(), /发起方补充任务/);
    await branch('等待复核');
    assert.deepEqual(await controls(), ['恢复处理队列']);
    await act('drain');
    assert.equal(await p.locator('.message.user').filter({hasText:'等待的新任务'}).count(),1);
  });
  await test('归档整场会话时等待方不能因共享中断启动任务或完成待处理操作', async ({p,act,chat,fork,compress,branch,snapshot})=>{
    await chat('本次响应将被归档');
    await fork('归档等待方',undefined,'只保留在队列中');
    const tail = (await snapshot()).path.length - 1;
    await compress(tail,tail);
    await act('session-menu');
    await act('archive-session');
    await act('settings');
    await p.getByRole('button',{name:'已归档会话',exact:true}).click();
    await act('restore-session');
    await act('close');
    await p.locator('.session-row').filter({hasText:'列表页改版'}).locator('[data-act="session"]').click();
    await branch('归档等待方');
    assert.match(await p.locator('.branch-heading').innerText(), /已停止/);
    assert.match(await p.locator('.queue').innerText(), /只保留在队列中/);
    assert.match(await p.locator('.chat-body').innerText(), /中断/);
  });
  async function startCompression(p, act, chat) {
    await act('model');
    await p.getByText('原型验证条件').click();
    await p.locator('#request-test').selectOption({label:'压缩本次响应（分步演示）'});
    await act('set-model');
    await chat('检查分页并压缩本次响应');
  }
  await test('主动省略 · Agent 直接省略本次响应，替换后停止也把结果写回共享原文', async ({p,act,chat,fork,branch})=>{
    await act('model');
    await p.getByText('原型验证条件').click();
    await p.locator('#request-test').selectOption({label:'主动省略本次响应（分步演示）'});
    await act('set-model');
    await chat('省略这次响应');
    await fork('查看原响应');
    await branch('前端实现');
    assert.doesNotMatch(await p.locator('.message.agent').last().textContent(), /生成摘要/);
    await act('replace-response');
    assert.match(await p.locator('.message.omission').innerText(),/已省略 1 条记录/);
    await act('stop');
    await p.reload();
    await act('continue');
    await act('request-view',p.locator('.message.agent').last());
    assert.match(await p.locator('#modal').innerText(),/省略记录/);
    assert.doesNotMatch(await p.locator('#modal').textContent(),/压缩上下文/);
    await act('close');
    await branch('查看原响应');
    const original = p.locator('.message.agent').last();
    await original.locator('summary').click();
    assert.match(await original.innerText(),/压缩上下文 · 已完成[\s\S]*省略记录已替换原文/);
    assert.equal(await p.locator('.message.omission').count(),0);
    await original.getByRole('button',{name:'查看替换出处'}).click();
    assert.match(await p.locator('#modal-title').innerText(),/省略记录的来源/);
    assert.match(await p.locator('#modal .sample').textContent(),/省略这次响应/);
    assert.equal(await p.locator('#modal [data-act="source"]').count(),0);
  });
  await test('关闭首个窗口后仍按发起分支中止，保留已完成的同组调用', async ({p,context,act,chat,fork})=>{
    await act('model');
    await p.getByText('原型验证条件').click();
    await p.locator('#request-test').selectOption('tools');
    await act('set-model');
    await chat('读取两个文件');
    await fork('共享文件',undefined,'核查这两项');
    const other = await context.newPage();
    other.setDefaultTimeout(3500);
    await other.goto(url);
    await p.close();
    const open = name => other.locator('.branch-link').filter({hasText:name}).click();
    await open('共享文件');
    await other.getByRole('button',{name:'停止本分支，保留共享执行'}).click();
    await open('前端实现');
    await other.getByRole('button',{name:'停止本分支并中止共享执行'}).click();
    await open('共享文件');
    assert.match(await other.locator('.message.agent').last().textContent(), /读取文件 · 已完成.*读取文件 · 已中止/);
    assert.match(await other.locator('.queue').innerText(), /核查这两项/);
  });
  await test('压缩本次响应先替换再写回，旧路径上的任务等写回才开始', async ({p,act,chat,fork,branch})=>{
    await startCompression(p,act,chat);
    await fork('保留原文',undefined,'复核原文');
    await branch('前端实现');
    await act('replace-response');
    assert.equal(await p.locator('.message.summary').count(),1);
    assert.match(await p.locator('.queue').innerText(),/等待写回/);
    await branch('保留原文');
    assert.match(await p.locator('.queue').innerText(),/复核原文/);
    assert.equal(await p.locator('.message.summary').count(),0);
    await branch('前端实现');
    await act('write-result');
    assert.match(await p.locator('.branch-heading').innerText(),/空闲/);
    await act('source', p.locator('.message.summary'));
    assert.match(await p.locator('#modal .tool-group').textContent(),/压缩上下文 · 已完成/);
    await act('close');
    await chat('沿摘要推进');
    await act('request-view',p.locator('.message.agent').last());
    assert.match(await p.locator('#modal').textContent(),/压缩摘要/);
    assert.doesNotMatch(await p.locator('#modal').textContent(),/压缩上下文/);
    await act('close');
    await act('stop');
    await branch('保留原文');
    assert.equal(await p.locator('.message.user').filter({hasText:'复核原文'}).count(),1);
    assert.match(await p.locator('.message .tool-group').last().textContent(), /压缩上下文 · 已完成/);
    assert.match(await p.locator('.branch-heading').innerText(), /执行中/);
    await act('request-view',p.locator('.message.agent').last());
    assert.match(await p.locator('#modal').textContent(), /压缩上下文 · 已完成/);
    assert.doesNotMatch(await p.locator('#modal .refbox').filter({hasText:'压缩上下文'}).innerText(),/响应已中断/);
  });
  await test('替换前停止发起方保留原文，停止等待方不取消压缩', async ({p,act,chat,fork,branch})=>{
    await startCompression(p,act,chat);
    await fork('检查原文',undefined,'不要自动执行');
    assert.equal(await p.locator('[data-act="replace-response"]').count(),0);
    await act('stop');
    await branch('前端实现');
    assert.equal(await p.locator('[data-act="replace-response"]').count(),1);
    await fork('仍在等待',undefined,'独立复核');
    await branch('前端实现');
    await act('stop');
    for (const name of ['前端实现','检查原文']) {
      await branch(name);
      assert.equal(await p.locator('.message.summary').count(),0);
      assert.match(await p.locator('.message.agent').last().textContent(), /压缩上下文 · 已中止.*已收到/);
      assert.match(await p.locator('.branch-heading').innerText(),/已停止/);
    }
    assert.match(await p.locator('.queue').innerText(), /不要自动执行/);
    await branch('仍在等待');
    assert.match(await p.locator('.branch-heading').innerText(),/执行中/);
    assert.equal(await p.locator('.message.user').filter({hasText:'独立复核'}).count(),1);
    assert.equal(await p.locator('.message .tool-item').filter({hasText:'压缩上下文 · 已中止'}).count(),1);
  });
  await test('另一窗口中止压缩时已展开的来源和整段详情同步更新', async ({p,act,chat,fork,branch,context})=>{
    await startCompression(p,act,chat);
    await fork('原文分支');
    await branch('前端实现');
    await act('replace-response');
    const controller = await context.newPage();
    controller.setDefaultTimeout(3500);
    await controller.goto(url);
    const reader = await context.newPage();
    reader.setDefaultTimeout(3500);
    await reader.goto(url);
    await reader.locator('.branch-link').filter({hasText:'原文分支'}).click();
    await reader.locator('.branch-heading').filter({hasText:'原文分支'}).waitFor();
    await reader.locator('[data-act="tab"][data-id="context"]').click();
    await reader.locator('[data-act="segment"]').last().click();
    await act('source',p.locator('.message.summary'));
    for (const page of [p,reader]) {
      await page.locator('#modal[open] .tool-group summary').click();
      assert.match(await page.locator('#modal').innerText(),/响应进行中[\s\S]*等待写回/);
    }
    await act('stop',controller);
    for (const page of [p,reader]) {
      await page.locator('#modal[open] .sample').filter({hasText:'响应已中断'}).waitFor();
      assert.match(await page.locator('#modal .tool-group[open]').innerText(),/压缩上下文 · 已完成/);
      assert.doesNotMatch(await page.locator('#modal').textContent(),/执行中|等待写回/);
    }
  });
  for (const end of ['停止发起方','重开页面']) {
    await test('替换后' + end + '保留摘要，原响应只记一次成功并标明中断', async ({p,act,chat,fork,branch,settle})=>{
      await startCompression(p,act,chat);
      await fork('原路径',undefined,'旧路径后续任务');
      await branch('前端实现');
      await act('replace-response');
      if (end === '停止发起方') await act('stop');
      else await p.reload();
      assert.equal(await p.locator('.message.summary').count(),1);
      await act('source', p.locator('.message.summary'));
      assert.match(await p.locator('#modal').textContent(),/响应已中断.*压缩上下文 · 已完成/);
      await act('close');
      await act('continue');
      await settle();
      assert.equal(await p.locator('.message.summary').count(),1);
      assert.doesNotMatch(await p.locator('.chat-body').textContent(),/压缩上下文/);
      await branch('原路径');
      if (end === '重开页面') {
        assert.match(await p.locator('.queue').innerText(),/旧路径后续任务/);
        await act('drain');
      }
      assert.equal(await p.locator('.message .tool-item').filter({hasText:'压缩上下文 · 已完成'}).count(),1);
      assert.equal(await p.locator('.message .pill.stop').count(),1);
      assert.equal(await p.locator('.message.user').filter({hasText:'旧路径后续任务'}).count(),1);
      await act('request-view',p.locator('.message.agent').last());
      const original = p.locator('#modal .refbox').filter({hasText:'压缩上下文'});
      assert.match(await original.innerText(),/响应已中断/);
      assert.match(await original.textContent(),/压缩上下文 · 已完成/);
    });
  }
  async function sendDelayedSummary(p,act) {
    await act('summary-send');
    await p.locator('#target').selectOption({label:'回归验证 · 已停止'});
    await p.locator('#range-from').selectOption({index:0});
    await p.locator('#range-to').selectOption({index:0});
    await p.getByText('原型验证条件').click();
    await p.locator('#slow-summary').check();
    await act('apply-range');
    await act('return-chat');
  }
  await test('重开后向其他分支发送延迟摘要不启动自己的队列', async ({p,act,chat,fork,branch})=>{
    await startCompression(p,act,chat);
    await fork('等待复核',undefined,'要等我确认的任务');
    await branch('前端实现');
    await act('replace-response');
    await branch('等待复核');
    await p.reload();
    await sendDelayedSummary(p,act);
    await p.clock.fastForward(6500);
    assert.match(await p.locator('.branch-heading').innerText(), /空闲/);
    assert.match(await p.locator('.queue').innerText(), /要等我确认的任务/);
    await branch('回归验证');
    assert.match(await p.locator('.queue').innerText(), /等待复核/);
    await branch('等待复核');
    await act('drain');
    assert.equal(await p.locator('.message.user').filter({hasText:'要等我确认的任务'}).count(),1);
  });
  await test('重开后取消新压缩不会放行旧队列，收到新消息才按序写入', async ({p,act,chat,compress})=>{
    await chat('被中断的工作');
    await chat('原先排队的任务');
    await p.reload();
    await compress(0,0,true);
    await act('cancel-job');
    await act('return-chat');
    assert.match(await p.locator('.branch-heading').innerText(),/空闲/);
    assert.match(await p.locator('.queue').innerText(),/原先排队的任务/);
    await chat('重开后收到的新任务');
    const messages = await p.locator('.message.user .bubble').allTextContents();
    assert.deepEqual(messages.slice(-2), ['原先排队的任务','重开后收到的新任务']);
  });
  await test('发起方重开后生成外发摘要，继续工作和恢复队列仍可分别选择', async ({p,act,chat})=>{
    await startCompression(p,act,chat);
    await chat('发起方排队消息');
    await p.reload();
    await sendDelayedSummary(p,act);
    for (const phase of ['生成中','投递后']) {
      if (phase === '投递后') await p.clock.fastForward(6500);
      assert.equal(await p.getByRole('button',{name:'继续',exact:true}).count(),1,phase);
      assert.equal(await p.getByRole('button',{name:'恢复处理队列'}).count(),1,phase);
      assert.match(await p.locator('.queue').innerText(),/发起方排队消息/);
    }
    await act('continue');
    assert.match(await p.locator('.queue').innerText(),/发起方排队消息/);
  });
  await test('重开后不补做失败的手动压缩，取消的排队消息不会再次出现', async ({p,act,compress,chat})=>{
    await compress(0,0,true);
    await chat('已取消的输入');
    await act('cancel-q');
    await chat('待处理的输入');
    await p.reload();
    const queue = await p.locator('.queue').innerText();
    assert.doesNotMatch(queue,/已取消的输入|容量不足|重试/);
    assert.match(queue,/待处理的输入/);
    await act('drain');
    assert.equal(await p.locator('.message.user').filter({hasText:'待处理的输入'}).count(),1);
  });
  await test('响应结束后仍能停止生成中的手动摘要，重开另一窗口不补发或恢复已取消的消息', async ({p,context,act,branch,chat,settle})=>{
    const other = await context.newPage();
    other.setDefaultTimeout(3500);
    await other.goto(url);
    await act('direct');
    await p.locator('#target').selectOption({label:'回归验证 · 已停止'});
    await p.locator('#direct-text').fill('取消后不要再入队');
    await act('apply-direct');
    await branch('回归验证');
    await act('cancel-q');
    await p.locator('.pending.row').waitFor({state:'detached'});
    await branch('前端实现');
    await p.locator('.branch-heading').filter({hasText:'前端实现'}).waitFor();
    await chat('先完成这轮响应');
    await act('summary-send');
    await p.locator('#target').selectOption({label:'回归验证 · 已停止'});
    await p.locator('#range-from').selectOption({index:0});
    await p.locator('#range-to').selectOption({index:0});
    await p.getByText('原型验证条件').click();
    await p.locator('#slow-summary').check();
    await act('apply-range');
    await p.locator('.pending').filter({hasText:'正在生成摘要'}).waitFor();
    await settle();
    await act('return-chat');
    await p.locator('.branch-heading').filter({hasText:'空闲'}).waitFor();
    await act('stop');
    await p.locator('.branch-heading').filter({hasText:'已停止'}).waitFor();
    await p.clock.fastForward(6500);
    await other.reload();
    await other.locator('.branch-link').filter({hasText:'回归验证'}).click();
    await other.locator('.branch-heading').filter({hasText:'回归验证'}).waitFor();
    assert.equal(await other.locator('.pending.row').count(),0);
    assert.doesNotMatch(await other.locator('.chat-body').innerText(),/取消后不要再入队/);
  });
  await test('停止等待方不影响发起方完成，恢复后不重放共享工具', async ({p,act,chat,fork,branch,settle})=>{
    await act('model');
    await p.getByText('原型验证条件').click();
    await p.locator('#request-test').selectOption('tools');
    await act('set-model');
    await chat('核对文件');
    await fork('只等结果',undefined,'核对失败原因');
    await act('stop');
    await settle();
    assert.match(await p.locator('.branch-heading').innerText(),/已停止/);
    assert.match(await p.locator('.queue').innerText(),/核对失败原因/);
    assert.match(await p.locator('.message.agent').last().textContent(),/读取文件 · 已完成.*读取文件 · 失败/);
    await act('drain');
    assert.equal(await p.locator('.message.user').filter({hasText:'核对失败原因'}).count(),1);
    assert.equal(await p.locator('.message .tool-item').filter({hasText:'src/api/pagination.ts'}).count(),1);
    await branch('前端实现');
    assert.match(await p.locator('.branch-heading').innerText(), /空闲/);
  });
  await test('双重分叉、三方均停止、相同中断记录', async ({
    p,
    act,
    chat,
    snapshot,
    fork,
    branch,
    settle,
  }) => {
    await chat('读取中');
    const root = await snapshot();
    await fork('等待一');
    await fork('等待二');
    assert.equal((await snapshot()).active, root.active);
    await act('stop');
    await branch('等待一');
    await act('stop');
    await branch('前端实现');
    assert.equal((await snapshot()).state, 'run');
    await act('stop');
    await settle();
    for (const name of ['前端实现', '等待一', '等待二']) {
      await branch(name);
      const b = await snapshot();
      assert.equal(b.turns.at(-1).at(-1).id, root.active);
      assert.equal(b.turns.at(-1).at(-1).interrupted, true);
      assert.equal(b.state, 'stop');
    }
  });
  await test('源分支历史与 Agent 段内分叉边界', async ({ p, act, snapshot, branch, choose }) => {
    await p.locator('.navitem').filter({ hasText: '接口错误处理' }).click();
    await branch('重试验证');
    await act('details');
    await act('tree-origin');
    await act('origin-context');
    assert.match(await p.locator('.historybar').innerText(), /过去/);
    await act('segment');
    assert.match(await p.locator('#modal').innerText(), /已从检查完成的位置创建验证分支/);
    assert.equal(await p.locator('#modal [data-act="fork-at"]').count(), 1);
    await act('close');
    await branch('重试验证');
    await choose('tab', 'context');
    await p.locator('[data-act="segment"]').first().click();
    assert.ok(!(await p.locator('#modal').innerText()).includes('已从检查完成的位置创建验证分支'));
  });
  await test('未出现响应时分叉和停止、共享同组工具的成功与错误', async ({
    p,
    act,
    chat,
    fork,
    snapshot,
    branch,
    settle,
  }) => {
    async function mode(v) {
      await act('model');
      await p.getByText('原型验证条件').click();
      await p.locator('#request-test').selectOption(v);
      await act('set-model');
    }
    await mode('before');
    await chat('检查加载');
    assert.equal((await snapshot()).turns.at(-1).length, 1);
    await fork('只继承提问');
    assert.equal((await snapshot()).state, 'idle');
    await branch('前端实现');
    await act('stop');
    assert.equal((await snapshot()).turns.at(-1).length, 1);
    await branch('只继承提问');
    await mode('tools');
    await chat('检查文件');
    const old = await snapshot();
    await fork('共享读文件');
    assert.deepEqual(
      (await snapshot()).turns
        .at(-1)
        .at(-1)
        .tools.map((t) => t.status),
      ['已完成', '执行中'],
    );
    await settle();
    assert.deepEqual(
      (await snapshot()).turns
        .at(-1)
        .at(-1)
        .tools.map((t) => t.status),
      ['已完成', '失败'],
    );
    assert.equal((await snapshot()).turns.at(-1).at(-1).id, old.active);
  });
  await test('延迟摘要按实际投递顺序写入、Agent 队列项权限', async ({
    p,
    act,
    choose,
    chat,
    snapshot,
    branch,
    settle,
  }) => {
    async function sendSummary(slow) {
      await choose('tab', 'context');
      await act('summary-send');
      await p.locator('#target').selectOption({ label: '回归验证 · 已停止' });
      if (slow) {
        await p.getByText('原型验证条件').click();
        await p.locator('#slow-summary').check();
      }
      await act('apply-range');
    }
    await sendSummary(true);
    await branch('回归验证');
    await chat('用户先投递');
    await branch('前端实现');
    await act('direct');
    await p.locator('#target').selectOption({ label: '回归验证 · 已停止' });
    await p.locator('#direct-text').fill('直接消息');
    await act('apply-direct');
    await sendSummary(false);
    await branch('回归验证');
    assert.equal((await snapshot()).queue.length, 3);
    await p.clock.fastForward(6100);
    const queued = (await snapshot()).queue;
    assert.equal(queued.length, 4);
    assert.deepEqual(queued.slice(0, 2), ['用户先投递', '直接消息']);
    await act('drain');
    assert.deepEqual(
      (await snapshot()).turns
        .at(-1)
        .slice(0, 4)
        .map((r) => r.body),
      queued,
    );
    await p.locator('.navitem').filter({ hasText: '发布前检查' }).click();
    assert.equal((await snapshot()).queue.length, 1);
    assert.equal(await p.locator('[data-act="cancel-q"]').count(), 0);
  });
  await test('接收分支可在对话和上下文核对同一条消息，检索可定位前后文', async ({ p, act }) => {
    const received = p.locator('.message').filter({hasText:'使用 next_cursor'});
    assert.match(await received.innerText(), /接口约定[\s\S]*分支消息/);
    await act('source', received);
    assert.match(await p.locator('#modal').innerText(), /发送分支[\s\S]*接口约定[\s\S]*接收分支[\s\S]*前端实现/);
    await act('close');
    await p.getByRole('button',{name:'上下文',exact:true}).click();
    await p.locator('.seg-entry').filter({hasText:'接收接口约定'}).click();
    assert.match(await p.locator('#modal').innerText(), /来自 接口约定[\s\S]*next_cursor/);
    await act('source', p.locator('#modal')); await act('close');
    await act('search'); await p.locator('#query').fill('这次列表改版'); await act('hit'); await act('hit-branch');
    assert.match(await p.locator('.chat-body').innerText(), /这次列表改版/);
  });
  await test('模拟请求沿用有序上下文、压缩后只含摘要', async ({ p, act, chat, snapshot, compress }) => {
    await compress(0, 1);
    await chat('查看当前上下文');
    const b = await snapshot(),
      response = b.turns.at(-1).at(-1);
    assert.deepEqual(
      response.requestView.items,
      b.turns
        .flat()
        .slice(0, -1)
        .map((r) => r.id),
    );
    await act('request-view');
    assert.match(await p.locator('#modal').innerText(), /压缩摘要/);
    assert.match(await p.locator('#modal').innerText(), /Anthropic/);
  });
  await test(
    '952 像素工作台、浏览会话树和草稿归属',
    async ({ p, act, snapshot, branch }) => {
      await branch('回归验证');
      await p.locator('#draft').fill('留在回归分支');
      const before = await snapshot();
      assert.equal(await p.locator('.explorer,.timeline-node,.panelbox').count(),0);
      assert.equal(await p.locator('.session-branches').count(),1);
      await act('fold-session');
      assert.equal(await p.locator('.branch-link').count(),0);
      assert.equal((await snapshot()).id,before.id);
      await act('fold-session'); await branch('接口约定'); await branch('回归验证');
      assert.equal(await p.locator('#draft').inputValue(),'留在回归分支');
    },
    { viewport: { width: 952, height: 1032 } },
  );
  await test(
    '120 条分支、10000 个历史节点的查找与分页',
    async ({ p, act, branch }) => {
      await p.evaluate(() => {
        const s = makeSession('大规模会话', wNow().id);
        db.sessions.push(s);
        const first = makeBranch(s, '起点', 'm1');
        first.path.push(segment(s,'共同约定',[record(s,'user','复核各项任务。')]));
        for (let i = 1; i < 120; i++) {
          const parent = i < 96 ? first : s.branches[i - 1];
          makeBranch(s, '任务 ' + i, 'm1', {branch:parent.id,path:[...parent.path],point:tailPoint(s,parent.path)});
        }
        const last = s.branches.at(-1);
        for (let k = 0; k < 500; k++) {
          const ids = [];
          for (let j = 0; j < 20; j++) {
            const n = k * 20 + j,
              id = 'load-r-' + n;
            ids.push(id);
            s.records[id] = { id, role: 'agent', body: '记录编号 ' + n + '。', time: '12:00' };
          }
          const id = 'load-s-' + k;
          s.segments[id] = { id, title: '阶段 ' + k, records: ids };
          last.path.push(id);
        }
        if (!save()) throw Error('压测样例保存失败');
        go(s, first);
      });
      assert.equal(await p.locator('.session-branches .branch-link').count(), 5);
      assert.equal(await p.locator('.nav .branch-fold, .nav .rail, .nav #tree-query').count(), 0);
      await act('all-branches');
      await p.locator('.branch-fold').first().click();
      assert.equal(await p.locator('.tree-link').count(), 1);
      await p.locator('.branch-fold').first().click();
      assert.equal(await p.locator('.tree-link').count(), 96);
      await p.locator('#tree-query').fill('任务 119');
      assert.match(await p.locator('.tree-link').innerText(), /分自 任务 118/);
      await p.locator('#tree-query').press('Enter');
      assert.equal(await p.locator('#relations').count(),0);
      assert.match(await p.locator('.branch-row.is-active').innerText(), /任务 119/);
      assert.match(await p.locator('.chat-body').innerText(), /记录编号 9999/);
      await act('search'); await p.locator('#query').fill('记录编号 56。');
      assert.equal(await p.locator('#matches .entry').count(),1);
      await act('hit');
      assert.ok(await p.locator('#rec-load-r-56').isVisible());
      assert.ok((await p.locator('.chat-body .message').count()) <= 32);
      assert.equal(await p.locator('.timeline-node').count(), 0);
      await branch('任务 95');
      assert.match(await p.locator('.branch-heading').innerText(), /任务 95/);
      await act('search');
      await p.locator('#query').fill('记录编号 ');
      assert.equal(await p.locator('#matches .entry').count(), 24);
      for (let i = 0; i < 4; i++) await p.locator('[data-act="search-page"][data-id="1"]').click();
      assert.match(await p.locator('#matches .entry').first().innerText(), /记录编号 96。/);
    },
    { viewport: { width: 952, height: 1032 } },
  );
  await test(
    '手机从侧栏选择分支后直接回到对话',
    async ({ p, act, snapshot }) => {
      await act('toggle-nav');
      assert.equal(await p.locator('.session-branches').count(),1);
      await p.locator('.branch-link').filter({hasText:'接口约定'}).click();
      assert.equal((await snapshot()).name,'接口约定');
      assert.ok(await p.locator('#draft').isVisible());
      assert.ok(await p.locator('.nav').isHidden());
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    },
    { viewport: { width: 390, height: 844 } },
  );
  await test('公开规模样例独立于正在使用的会话', async ({ p, act, snapshot }) => {
    const original = await snapshot();
    await p.locator('#draft').fill('原会话的草稿');
    await p.goto(url + '?example=large-tree&view=tree');
    assert.ok(await p.locator('.session-branches').isVisible());
    assert.ok(await p.locator('#relations').isVisible());
    assert.deepEqual(
      await p.evaluate(() => [sNow().branches.length, Object.keys(sNow().records).length]),
      [120, 10000],
    );
    await act('search'); await p.locator('#query').fill('样例 137：');
    assert.equal(await p.locator('#matches .entry').count(),2);
    await p.goto(url);
    assert.equal((await snapshot()).id, original.id);
    assert.equal(await p.locator('.session-branches .branch-link').count(), 4);
    assert.equal(await p.locator('#draft').inputValue(), '原会话的草稿');
  });
  await test('会话和分支各有自己的入口，查找名称与记录按对象隔离', async ({ p, act, snapshot, branch }) => {
    const branchId = (await snapshot()).id;
    assert.match(await p.locator('.crumb h1').innerText(), /列表页改版/);
    assert.equal(await p.locator('main h1, main .inspector, .nav [data-act="search"]').count(), 0);
    assert.deepEqual(await p.locator('.chatbar .tab').allTextContents(), ['对话','上下文']);
    await p.locator('#session-filter').fill('接口错');
    assert.equal(await p.locator('#session-results [data-act="session"]:visible').count(), 1);
    assert.equal((await snapshot()).id, branchId);
    await p.locator('#session-filter').fill('');
    await branch('回归验证');
    await p.locator('#draft').fill('保留这份草稿');
    await p.getByRole('button', {name:'接口错误处理',exact:true}).click();
    await p.getByRole('button', {name:'列表页改版',exact:true}).click();
    assert.equal((await snapshot()).name,'回归验证');
    assert.equal(await p.locator('#draft').inputValue(),'保留这份草稿');
    await p.keyboard.press('Control+k');
    assert.match(await p.locator('#modal-title').innerText(), /列表页改版/);
    assert.ok(await p.locator('#include-refs').isChecked());
    await p.locator('#scope').selectOption('branch');
    assert.equal(await p.locator('#include-refs').isChecked(), false);
    await p.locator('#query').fill('完全没有匹配记录xyz');
    assert.match(await p.locator('#matches').innerText(), /没有匹配记录/);
    await p.keyboard.press('Escape');
    await p.locator('[data-act="tab"][data-id="context"]').click();
    assert.equal(await p.locator('#draft').count(), 0);
    await p.locator('[data-act="tab"][data-id="chat"]').click();
    assert.equal(await p.locator('#draft').inputValue(),'保留这份草稿');
  });
  await test('单分支、空上下文、只读归档和工作区技能来源', async ({ p, act, chat, fork }) => {
    await act('new-session');
    await chat('核对归档后的只读边界');
    assert.equal(await p.locator('.session-branches,.session-fold').count(),0);
    await act('details');
    assert.equal(await p.locator('#modal [data-act="direct"]').count(),0);
    await act('close');
    await fork('空上下文',0);
    await p.locator('[data-act="tab"][data-id="context"]').click();
    assert.equal(await p.locator('[data-act="compress"],[data-act="summary-send"]').count(), 0);
    await act('session-menu');
    await act('archive-session');
    await act('settings');
    await p.getByRole('button',{name:'已归档会话',exact:true}).click();
    await p.locator('.archive-open').filter({hasText:'核对归档后的只读边界'}).click();
    await act('relations');
    const picker = p.locator('.tree-link');
    assert.equal(await picker.count(),2);
    await picker.first().click();
    assert.equal(await p.locator('#draft').count(),0);
    assert.equal(await p.locator('.message-actions [data-act^="reply-"]').count(),0);
    assert.ok(await p.locator('.message-actions .copy-message').count());
    await picker.filter({hasText:'空上下文'}).click();
    await act('close-relations');
    await act('details');
    assert.equal(await p.locator('#modal [data-act="rename-branch"],#modal [data-act="fork"]').count(),0);
    assert.equal(await p.locator('#modal a[target="_blank"]').count(),1);
    await act('close');
    await act('project-settings',p.locator('.current-project'));
    await p.getByText('查看技能来源',{exact:true}).click();
    assert.match(await p.locator('.project-skills').innerText(),/\.agents\/skills\/.*项目/s);
    assert.equal(await p.locator('#modal [data-act="choose-skill"]').count(),0);
    assert.match(await p.locator('#modal-title').innerText(),/Atlas Web/);
  });
  await test('非当前会话的归档、重命名、恢复与二次确认删除', async ({p,act,snapshot}) => {
    const cur = await snapshot();
    await p.locator('#draft').fill('留在前端的草稿');
    const group = p.locator('.project-group').filter({has:p.getByRole('button',{name:'Atlas API',exact:true})});
    const row = group.locator('.session-row');
    await row.hover();
    await row.locator('[data-act="archive-session"]').click();
    assert.equal(await row.count(),0);
    await act('settings');
    await p.getByRole('button',{name:'已归档会话',exact:true}).click();
    const archived = p.locator('.archived-row').filter({hasText:'分页接口契约'});
    assert.match(await archived.innerText(),/Atlas API/);
    await act('restore-session',archived);
    assert.equal(await archived.count(),0);
    await act('close');
    assert.equal(await p.locator('.current-project .project-name').innerText(),'Atlas Web');
    await row.hover();
    await row.locator('.session-more').click();
    await p.getByRole('menuitem',{name:'重命名'}).click();
    await p.locator('#edit-name').fill('接口回查');
    await act('save-session-name');
    assert.equal(await row.locator('.session-name').innerText(), '接口回查');
    async function remove(){
      await row.hover();
      await row.locator('.session-more').click();
      await p.getByRole('menuitem',{name:'删除会话…'}).click();
      assert.match(await p.locator('#modal').innerText(),/接口回查/);
    }
    await remove(); await act('close');
    assert.equal(await row.count(),1);
    await remove(); await act('delete-session');
    assert.equal(await row.count(),0);
    assert.equal((await snapshot()).id,cur.id);
    assert.equal(await p.locator('#draft').inputValue(),'留在前端的草稿');
  });
  await test('父子目录、跨工作区创建与后台执行状态',async ({p,act,chat,snapshot,settle})=>{
    const groups=p.locator('.project-group');
    assert.equal(await groups.count(),2);
    const web=groups.filter({has:p.getByRole('button',{name:'Atlas Web',exact:true})});
    const api=groups.filter({has:p.getByRole('button',{name:'Atlas API',exact:true})});
    const row=web.locator('.session-row').filter({has:p.getByRole('button',{name:'列表页改版',exact:true})});
    await chat('检查运行状态');
    assert.equal(await row.locator('.session-state').innerText(),'运行中');
    await api.locator('.folder-fold').click(); assert.equal(await api.locator('.session-row').count(),0);
    await api.locator('.project-new').click();
    assert.match(await p.locator('#start-title').innerText(),/Atlas API/);
    assert.equal(await api.locator('.session-row').count(),1);
    await chat('检查接口兼容性');
    assert.match(await p.locator('.crumb').innerText(),/Atlas API/);
    assert.equal(await api.locator('.session-row').count(),2);
    assert.equal(await row.locator('.session-state').innerText(),'运行中');
    await settle(); assert.equal(await row.locator('.session-state').innerText(),'未运行');
    await p.getByRole('button',{name:'Atlas Web',exact:true}).click();
    assert.equal((await snapshot()).name,'前端实现');
    assert.deepEqual(await p.locator('.chatbar .tab').allTextContents(), ['对话','上下文']);
    await p.getByRole('button',{name:'上下文',exact:true}).click();
    assert.equal(await p.locator('.explorer').count(),0);
    assert.ok(await p.locator('.context-head').isVisible());
  });
  await test('外观跟随系统、手动锁定和两套主题的文字对比度', async ({p,act}) => {
    await p.emulateMedia({colorScheme:'dark'});
    const mode = async expected => p.waitForFunction(v=>document.documentElement.dataset.theme===v,expected);
    await mode('dark');
    await act('settings');
    assert.ok(await p.locator('#appearance-panel').isVisible());
    assert.ok(await p.locator('.theme-card.system input').isChecked());
    for (const theme of ['light','dark']) {
      await p.emulateMedia({colorScheme:theme});
      await mode(theme);
      const contrast = await p.evaluate(()=>{
        const style = getComputedStyle(document.documentElement);
        const lightness = token=>{
          const hex = style.getPropertyValue('--'+token).trim().slice(1);
          const digits = hex.length===3 ? hex.split('').map(x=>x+x) : hex.match(/../g);
          return digits.reduce((sum,n,i)=>{
            const v = parseInt(n,16)/255;
            return sum + [0.2126,0.7152,0.0722][i]*(v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
          },0);
        };
        const ratio = (a,b)=>(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
        return [['ink','surface'],['on-accent','accent'],['muted','surface'],['subtle','side']]
          .map(pair=>ratio(...pair.map(lightness)));
      });
      assert.ok(contrast.every(r=>r>=4.5),theme+': '+contrast);
      await p.locator('.theme-card.'+theme).click();
      await p.emulateMedia({colorScheme:theme==='dark'?'light':'dark'});
      assert.equal(await p.locator('html').getAttribute('data-theme'),theme);
      await p.locator('.theme-card.system').click();
      await mode(theme==='dark'?'light':'dark');
    }
    await p.locator('.theme-card.system input').press('ArrowRight');
    assert.ok(await p.locator('.theme-card.light input').isChecked());
  });

  await test('正文与代码互不覆盖，真实消息、工具、预览和草稿随字号重排', async ({p,act,snapshot}) => {
    const before = await snapshot();
    const css = sel=>p.locator(sel).first().evaluate(el=>{
      const c=getComputedStyle(el);
      return [c.fontFamily,c.fontSize];
    });
    const nav = await css('.session-name'), action = await css('.message .textact');
    await p.locator('.tool-group summary').first().click();
    const text = '保留这份多行草稿\n'+ '对照上一轮的分页记录，'.repeat(15);
    await p.locator('#draft').fill(text);
    await act('settings');
    const choose = (name,val)=>p.locator('#appearance-panel [name='+name+']').selectOption(val);
    const initialCode = await css('.bubble code');
    assert.equal(initialCode[1],'14px');
    await choose('bodyFont','serif');
    await choose('bodySize','22');
    const body = await css('.appearance-preview p');
    assert.equal(body[1],'22px');
    assert.match(body[0],/Georgia/);
    for (const selector of ['.message.agent .bubble','.message.user .bubble','.message.branch .bubble','#draft','#draft-marks'])
      assert.deepEqual(await css(selector),body,selector);
    assert.deepEqual(await css('.bubble code'),initialCode);
    const fonts = await p.locator('#codeFont option').allTextContents();
    if (fonts.length>1) await choose('codeFont',fonts[1]);
    await choose('codeSize','12');
    assert.ok(await p.getByRole('button',{name:'减小代码字号'}).isDisabled());
    assert.ok(await p.getByRole('button',{name:'增大正文字号'}).isDisabled());
    const code = await css('.appearance-preview code');
    assert.equal(code[1],'12px');
    if (fonts.length>1) assert.ok(code[0].includes(fonts[1]));
    for (const selector of ['.tool-item code','.bubble code']) assert.deepEqual(await css(selector),code);
    assert.deepEqual(await css('.message.agent .bubble'),body);
    await p.getByRole('button',{name:'增大代码字号'}).click();
    assert.equal((await css('.bubble code'))[1],'13px');
    await choose('codeSize','22');
    await choose('bodySize','12');
    assert.equal((await css('.message.agent .bubble'))[1],'12px');
    assert.equal((await css('.tool-item code'))[1],'22px');
    assert.deepEqual(await css('.session-name'),nav);
    assert.deepEqual(await css('.message .textact'),action);
    await p.keyboard.press('Escape');
    assert.ok(await p.locator('.tool-group[open]').count());
    assert.equal(await p.locator('#draft').inputValue(),text);
    assert.deepEqual(await snapshot(),before);
  });

  await test('外观在分支、工作区、窗口和重开后保留，恢复默认不动模型与历史', async ({p,context,act,branch,snapshot})=>{
    await p.emulateMedia({colorScheme:'light'});
    const data = await snapshot();
    await act('settings');
    const model = await p.locator('#global-default').inputValue();
    const second = await context.newPage();
    await second.goto(url+'?example=workspaces&view=appearance');
    await p.locator('.theme-card.dark').click();
    await p.locator('#bodyFont').selectOption('serif');
    await p.locator('[name=bodySize]').selectOption('20');
    await p.locator('[name=codeSize]').selectOption('18');
    await second.waitForFunction(()=>document.querySelector('[name=codeSize]').value==='18');
    assert.ok(await second.locator('.theme-card.dark input').isChecked());
    assert.equal(await second.locator('#bodyFont').inputValue(),'serif');
    await p.keyboard.press('Escape');
    await branch('接口约定');
    await p.getByRole('button',{name:'分页接口契约',exact:true}).click();
    const check = async () => {
      assert.equal(await p.locator('html').getAttribute('data-theme'),'dark');
      assert.equal(await p.locator('#draft').evaluate(el=>getComputedStyle(el).fontSize),'20px');
    };
    await check();
    await p.reload(); await check();
    await p.getByRole('button',{name:'列表页改版',exact:true}).click();
    await branch('前端实现');
    await act('settings');
    assert.equal(await p.locator('[name=codeSize]').inputValue(),'18');
    await p.locator('[data-restore]').click();
    assert.ok(await p.locator('.theme-card.system input').isChecked());
    assert.equal(await p.locator('html').getAttribute('data-theme'),'light');
    assert.equal(await p.locator('#global-default').inputValue(),model);
    await second.waitForFunction(()=>document.querySelector('[name=codeSize]').value==='14');
    assert.equal(await second.locator('[name=bodySize]').inputValue(),'15');
    for (const sel of ['#bodyFont','#codeFont']) assert.equal(await second.locator(sel).inputValue(),'system');
    await second.close();
    await p.reload();
    assert.deepEqual(await snapshot(),data);
    assert.equal(await p.locator('#draft').evaluate(el=>getComputedStyle(el).fontSize),'15px');
  });


  await test('应用设置的跨工作区归档、筛选、删除确认与窄屏双栏', async ({p,act}) => {
    const openSettings = () => act('settings',p.locator('.navbase'));
    const section = name => p.locator('.settings-nav').getByRole('button',{name,exact:true}).click();
    await openSettings();
    assert.equal(await p.locator('#modal-title').innerText(),'Trees Agent 设置');
    assert.deepEqual(await p.locator('.settings-category').allTextContents(),['外观','模型','已归档会话']);
    await section('已归档会话');
    assert.match(await p.locator('#archive-results').innerText(),/暂无已归档会话/);
    await act('close');
    for (const title of ['接口错误处理','分页接口契约']) {
      const row = p.locator('.session-row').filter({has:p.getByRole('button',{name:title,exact:true})});
      await row.hover();
      await act('archive-session',row);
    }
    const archivePage = p.locator('#archives-panel');
    await openSettings();
    await section('已归档会话');
    assert.equal(await p.locator('.archived-row').count(),2);
    const filter = p.locator('#archive-filter');
    await filter.fill('Atlas API');
    assert.equal(await p.locator('.archived-row').count(),1);
    assert.match(await p.locator('.archived-row').innerText(),/分页接口契约/);
    await filter.fill('无此工作区');
    assert.match(await p.locator('#archive-results').innerText(),/没有匹配/);
    await filter.fill('接口错误');
    await section('模型');
    await act('add-model');
    await p.locator('#provider').fill('暂存连接');
    await section('已归档会话');
    assert.equal(await filter.inputValue(),'接口错误');
    for (const width of [952,390,320]) {
      await p.setViewportSize({width,height:844});
      const nav = await p.locator('.settings-nav').boundingBox(), panel = await archivePage.boundingBox();
      assert.ok(nav.x + nav.width <= panel.x + 1);
      assert.equal(await archivePage.evaluate(e => e.scrollWidth <= e.clientWidth),true);
      assert.ok(await p.getByRole('button',{name:'恢复',exact:true}).isVisible());
    }
    const remove = () => act('delete-dialog',archivePage);
    await remove();
    assert.match(await p.locator('#archive-confirm').innerText(),/接口错误处理/);
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('.archived-row').count(),1);
    await remove();
    await act('delete-session',archivePage);
    assert.match(await p.locator('#archive-results').innerText(),/没有匹配/);
    await filter.fill('');
    assert.equal(await p.locator('.archived-row').count(),1);
    await section('模型');
    assert.equal(await p.locator('#provider').inputValue(),'暂存连接');
    await act('cancel-model');
    assert.ok(await p.locator('#global-default').isVisible());
    await act('close');
    await p.reload();
    await act('toggle-nav');
    await openSettings();
    await section('已归档会话');
    assert.equal(await p.locator('.archived-row').count(),1);
    assert.match(await p.locator('.archived-row').innerText(),/Atlas API/);
  });
  await test('窄屏持久更多入口与按键退出菜单',async({p,act})=>{
    await act('toggle-nav');
    const row=p.locator('.session-row.current');
    assert.ok(await row.locator('.session-more').isVisible());
    assert.equal(await row.locator('.quick-archive').isVisible(),false);
    await row.locator('.session-more').focus();
    await p.keyboard.press('Enter');
    await p.keyboard.press('End');
    assert.equal(await p.getByRole('menuitem',{name:'删除会话…'}).evaluate(e=>document.activeElement===e), true);
    await p.keyboard.press('Escape');
    assert.equal(await row.locator('.session-more').evaluate(e=>document.activeElement===e),true);
    await p.keyboard.press('Escape');
    await act('toggle-nav');
    await p.locator('.branch-link').filter({hasText:'回归验证'}).click();
    assert.ok(await p.locator('#draft').isVisible());
  },{viewport:{width:390,height:844}});
  await test('输入框自动增高、恢复和收缩，斜杠仅为当前草稿选用技能', async ({p,act,branch,snapshot}) => {
    const draft=p.locator('#draft');
    const height=async ()=>(await draft.boundingBox()).height;
    const base=await height();
    await draft.fill('第一行'); await draft.press('Shift+Enter'); await draft.pressSequentially('second');
    assert.ok(await height()>base);
    await draft.fill('长行内容'.repeat(240));
    assert.ok(await draft.evaluate(e=>e.scrollHeight>e.clientHeight));
    await branch('接口约定'); assert.equal(await height(),base);
    await branch('前端实现'); assert.ok(await height()>base);
    await draft.fill('/'); assert.equal(await p.locator('#composer-list [role=option]').count(),6);
    await draft.press('Escape'); assert.equal(await p.locator('#composer-list').isVisible(),false);
    await draft.fill('说明 /front'); await draft.press('Enter');
    assert.equal(await draft.inputValue(),'说明 '); assert.match(await p.locator('.skill-chip').innerText(),/frontend-check/);
    await act('clear-skill'); assert.equal(await p.locator('.skill-chip').count(),0);
    await draft.fill('/-'); await draft.press('ArrowDown'); await draft.press('Enter');
    await branch('接口约定'); assert.equal(await p.locator('.skill-chip').count(),0);
    await branch('前端实现'); await draft.fill('核对这次修改'); await draft.press('Enter');
    assert.equal((await snapshot()).turns.at(-1)[0].skill,'frontend-check');
    assert.equal(await p.locator('.skill-chip').count(),0); assert.equal(await height(),base);
    await draft.fill('docs/path'); assert.equal(await p.locator('#composer-list').isVisible(),false);
  });
  await test('斜杠命令复用确认表单，取消与确认均保留原分支草稿', async ({p, act, branch, snapshot}) => {
    const draft = p.locator('#draft');
    const original = await snapshot();
    const open = async (command) => {
      await draft.fill('准备继续 /' + command);
      await draft.press('Enter');
      assert.equal(await draft.inputValue(), '准备继续 ');
      assert.ok(await p.locator('#modal').isVisible());
    };
    for (const command of ['压缩','fork','新建分支','send']) {
      await open(command);
      await p.keyboard.press('Escape');
      assert.deepEqual((await snapshot()).path,original.path);
      assert.equal(await draft.inputValue(),'准备继续 ');
      assert.ok(await draft.evaluate(el => document.activeElement === el));
    }
    await open('分叉');
    assert.equal(await p.locator('#fork-point').inputValue(), original.path.at(-1));
    await p.locator('#fork-point').selectOption({index:1});
    await p.locator('#branch-name').fill('继承第一段');
    await act('confirm-fork');
    assert.deepEqual((await snapshot()).path,original.path.slice(0,1));
    await branch('前端实现');
    assert.equal(await draft.inputValue(),'准备继续 ');
    await open('branch');
    assert.equal(await p.locator('#fork-point').count(),0);
    assert.match(await p.locator('#fork-preview').innerText(),/空上下文/);
    await p.locator('#branch-name').fill('从头开始');
    await act('confirm-fork');
    assert.deepEqual((await snapshot()).path,[]);
    await draft.fill('/');
    assert.ok(await p.getByRole('option',{name:/压缩/}).isDisabled());
    await draft.press('Escape');
    await branch('前端实现');
    await open('分支发消息');
    await p.locator('#target').selectOption({label:'回归验证 · 已停止'});
    await p.locator('#direct-text').fill('只投递给回归分支');
    await act('apply-direct');
    assert.deepEqual((await snapshot()).turns,original.turns);
    await branch('回归验证');
    assert.deepEqual((await snapshot()).queue,['只投递给回归分支']);
    await branch('前端实现');
    await open('compact');
    await act('apply-range');
    assert.equal((await snapshot()).turns.at(-1)[0].role,'summary');
    assert.equal(await draft.inputValue(),'准备继续 ');
  });
  await test('目录逐层浏览、选择目录本身、编辑路径与本轮输入', async ({p,act,snapshot,branch}) => {
    const draft = p.locator('#draft'), menu = p.locator('#composer-list');
    await draft.fill('请核对 @');
    await p.getByRole('button',{name:'进入 src/',exact:true}).click();
    assert.equal(await draft.inputValue(),'请核对 @src/');
    await draft.press('ArrowLeft');
    assert.equal(await draft.inputValue(),'请核对 @');
    await menu.getByRole('option',{name:'src/',exact:true}).click();
    await p.keyboard.insertText('和 @src/views/');
    assert.equal(await menu.locator('[aria-selected=true]').innerText(),'ItemList.tsx');
    await draft.press('Enter');
    assert.equal(await draft.inputValue(),'请核对 @src/ 和 @src/views/ItemList.tsx ');
    await draft.press('Backspace');
    await draft.press('Backspace');
    assert.equal(await draft.inputValue(),'请核对 @src/ 和 ');
    await p.keyboard.insertText('@list.ts');
    await menu.getByRole('option',{name:'src/api/list.ts',exact:true}).click();
    await draft.press('Control+Home');
    await p.keyboard.insertText('今天');
    await branch('接口约定');
    assert.equal(await p.locator('#draft-marks mark').count(),0);
    await branch('前端实现');
    await p.reload();
    assert.deepEqual(await p.locator('#draft-marks mark').allTextContents(),['@src/','@src/api/list.ts']);
    await draft.press('Enter');
    const msg = (await snapshot()).turns.at(-1)[0];
    assert.deepEqual(msg.mentions.map(m=>m.path),['src/','src/api/list.ts']);
    assert.ok(msg.mentions.every(m=>msg.body.startsWith(m.text,m.start)));
    assert.equal(await p.locator('#draft-marks mark').count(),0);
    await act('request-view');
    assert.deepEqual(await p.locator('.request-selection').allTextContents(),['目录 · src/','文件 · src/api/list.ts']);
  });
  await test('提及分支按标识保存，查询留在本分支，Agent 代发才向对方投递', async ({p,act,branch,snapshot,settle}) => {
    const draft = p.locator('#draft');
    await draft.fill('请查询 @');
    const menu = p.locator('#composer-list');
    assert.doesNotMatch(await menu.innerText(),/重试验证|接口设计/);
    await menu.getByRole('option',{name:/回归验证/}).click();
    await p.keyboard.insertText('的上下文');
    await branch('回归验证');
    const target = await snapshot();
    await act('rename-branch');
    await p.locator('#edit-name').fill('回归 B');
    await act('save-branch-name');
    await branch('前端实现');
    assert.equal(await draft.inputValue(),'请查询 @回归 B 的上下文');
    await draft.press('Enter');
    await settle();
    const local = await snapshot();
    const query = local.turns.at(-1);
    assert.equal(query[0].mentions[0].id,target.id);
    assert.equal(query[1].tools[0].name,'查询分支上下文');
    assert.match(query[1].body,/回归 B/);
    await branch('回归 B');
    assert.deepEqual((await snapshot()).queue,[]);
    assert.deepEqual((await snapshot()).path,target.path);
    await branch('前端实现');
    await draft.fill('请给@回归');
    await draft.press('Enter');
    await p.keyboard.insertText('发消息：请复测超时');
    await draft.press('Enter');
    await settle();
    const sent = (await snapshot()).turns.at(-1);
    assert.equal(sent[1].tools[0].name,'发送分支消息');
    await branch('回归 B');
    assert.deepEqual((await snapshot()).queue,['请复测超时']);
    assert.equal(await p.locator('[data-act="cancel-q"]').count(),0);
    await act('drain');
    const result=(await snapshot()).turns.at(-1)[0];
    assert.equal(result.sender,local.id);
    assert.equal(result.actor,'Agent');
    assert.ok(result.sendPoint.endsWith('/'+sent[1].id));
  });
  await test('提及的排队、取消、普通文本与停止，保留未发送草稿的对象', async ({p,act,chat,settle,snapshot,branch}) => {
    const draft = p.locator('#draft');
    await chat('先处理这条消息');
    await draft.fill('请给 @回归');
    await draft.press('Enter');
    await p.keyboard.insertText('发消息：这条要取消');
    await draft.press('Enter');
    assert.equal(await p.locator('.pending mark').innerText(),'@回归验证');
    await act('cancel-q');
    await draft.fill('请给 @回归');
    await draft.press('Enter');
    await p.keyboard.insertText('发消息：排队发送');
    await draft.press('Enter');
    await draft.fill('保留 @接');
    await settle();
    assert.ok(await p.locator('#composer-list').isVisible());
    await draft.press('Enter');
    assert.equal(await draft.inputValue(),'保留 @接口约定 ');
    await settle();
    await branch('回归验证');
    assert.deepEqual((await snapshot()).queue,['排队发送']);
    await branch('前端实现');
    assert.equal(await draft.inputValue(),'保留 @接口约定 ');
    await chat('请给 @回归验证 发消息：只是普通文字');
    await settle();
    await draft.fill('请给 @回归');
    await draft.press('Enter');
    await p.keyboard.insertText('发消息：在投递前停止');
    await draft.press('Enter');
    await act('stop');
    await settle();
    await branch('回归验证');
    assert.deepEqual((await snapshot()).queue,['排队发送']);
  });
  await test('首条任务只提供工作区对象与技能，窄屏可滚动、选择并发送', async ({p,act,snapshot}) => {
    await act('toggle-nav');
    await act('new-session');
    const draft=p.locator('#draft'), menu=p.locator('#composer-list');
    await draft.fill('/');
    assert.doesNotMatch(await menu.innerText(),/分叉|压缩|分支发消息/);
    await menu.getByRole('option',{name:/code-review/}).click();
    await draft.fill('检查 @');
    assert.doesNotMatch(await menu.innerText(),/回归验证|分支/);
    const rect=await menu.boundingBox(), editor=await draft.boundingBox();
    assert.ok(rect.y>=0 && rect.y+rect.height<=editor.y && rect.x+rect.width<=320);
    await draft.press('ArrowRight');
    await p.getByRole('option',{name:'README.md',exact:true}).click();
    await draft.press('Enter');
    const msg=(await snapshot()).turns[0][0];
    assert.equal(msg.skill,'code-review');
    assert.equal(msg.mentions[0].path,'docs/README.md');
    await draft.fill('/');
    assert.ok(await p.getByRole('option',{name:/分支发消息/}).isDisabled());
    assert.equal(await menu.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  },{viewport:{width:320,height:670}});
  await test('触发位置、中文输入、多行文字、无结果与规模分支列表', async ({p,snapshot}) => {
    const draft=p.locator('#draft'), menu=p.locator('#composer-list');
    const before=await snapshot();
    for (const text of ['docs/path','dev@example.org','https://example.org/path']) {
      await draft.fill(text);
      assert.equal(await menu.isVisible(),false);
    }
    for (const text of ['/无此命令','@无此对象','@src/missing']) {
      await draft.fill(text);
      assert.match(await menu.innerText(),/没有匹配项/);
      await draft.press('Enter');
      assert.equal(await draft.inputValue(),text);
      await draft.press('Escape');
    }
    await draft.fill('前文 后文');
    await draft.evaluate(el=>el.setSelectionRange(3,3));
    await p.keyboard.insertText('@回归');
    await draft.dispatchEvent('keydown',{key:'Enter',isComposing:true});
    assert.ok(await menu.isVisible());
    await draft.press('Enter');
    assert.equal(await draft.inputValue(),'前文 @回归验证后文');
    await draft.press('Shift+Enter');
    assert.match(await draft.inputValue(),/验证\n后文/);
    assert.deepEqual((await snapshot()).path,before.path);
    await p.goto(url+'?example=large-tree');
    await draft.fill('@');
    assert.equal(await menu.locator('.icon').count()>=120,true);
    await draft.press('ArrowUp');
    assert.ok(await menu.evaluate(el=>el.scrollTop>0));
    await draft.fill('@游标边界');
    assert.ok(await menu.getByRole('option').count()>1);
  });

  await test('工作区首条任务的草稿、自动标题和单次提交', async ({p, act, snapshot, context}) => {
    const count = () => p.locator('.session-row').count();
    const original = await count();
    await p.locator('#draft').fill('原分支草稿');
    await act('new-session');
    const draft = p.locator('#draft');
    const send = p.getByRole('button',{name:'发送任务',exact:true});
    assert.equal(await count(),original);
    assert.equal(await p.locator('#modal').isVisible(),false);
    await draft.fill('   '); await draft.press('Enter');
    assert.ok(await send.isDisabled());
    const task = '请帮我排查分页重复请求。\n重点核对重试流程。';
    await draft.fill(task);
    await p.locator('#start-model').selectOption('m2');
    await p.getByRole('button',{name:'在「Atlas API」新建会话'}).click();
    assert.equal(await draft.inputValue(),'');
    await draft.fill('接口草稿');
    await p.getByRole('button',{name:'在「Atlas Web」新建会话'}).click();
    await p.reload();
    assert.equal(await draft.inputValue(),task);
    assert.equal(await p.locator('#start-model').inputValue(),'m2');
    const second = await context.newPage(); await second.goto(url);
    await second.getByRole('button',{name:'在「Atlas Web」新建会话'}).click();
    await second.locator('.start-workspace #draft').fill('另一个窗口的任务');
    await second.getByRole('button',{name:'发送任务',exact:true}).click();
    await p.getByRole('button',{name:'另一个窗口的任务',exact:true}).waitFor();
    assert.equal(await draft.inputValue(),task);
    assert.ok(await send.isVisible());
    await send.dblclick();
    await p.locator('.session-row.current').filter({hasText:'排查分页重复请求'}).waitFor();
    assert.equal(await count(),original+2);
    assert.equal(await p.locator('.crumb h1').innerText(),'排查分页重复请求');
    const active = await snapshot();
    assert.equal(active.model,'m2');
    assert.deepEqual(active.turns.flat().filter(r=>r.role==='user').map(r=>r.body),[task]);
    assert.equal(active.state,'run');
    await p.reload();
    assert.equal(await p.locator('.session-row.current .session-name').innerText(),'排查分页重复请求');
    await p.getByRole('button',{name:'列表页改版',exact:true}).click();
    await p.getByRole('heading',{name:'列表页改版',exact:true}).waitFor();
    assert.equal(await draft.inputValue(),'原分支草稿');
    await p.getByRole('button',{name:'在「Atlas API」新建会话'}).click();
    assert.equal(await draft.inputValue(),'接口草稿');
    await second.close();
  });

  await test('记录检索 · 工具命中、上下键定位、长消息摘录与 Esc', async ({p,act,chat,settle,snapshot}) => {
    await act('search');
    const q = p.locator('#query');
    await q.fill('列表');
    await q.press('ArrowDown');
    assert.equal(await p.locator('#matches .is-current').getAttribute('data-id'), '1');
    await q.press('ArrowUp');
    assert.equal(await p.locator('#matches .is-current').getAttribute('data-id'), '0');
    await q.fill('e104');
    assert.equal(await p.locator('#matches mark').innerText(),'E104');
    assert.match(await p.locator('#matches .entry').innerText(),/执行命令/);
    await q.press('Enter');
    await p.locator('.chat-body .tool-group[open]').waitFor();
    assert.match(await p.locator('.branch-heading').innerText(),/回归验证/);
    assert.match(await p.locator('.chat-body').innerText(),/expected 20 existing/);
    assert.equal(await p.locator('.tool-item mark.hit-term').innerText(),'E104');
    assert.match(await p.locator('.tool-group summary').last().innerText(),/失败/);
    await act('continue');
    await settle();
    await chat('测试长段落'.repeat(28) + '<核查尾部>');
    await settle();
    assert.ok((await snapshot()).turns.flat().some(r=>r.body.endsWith('<核查尾部>')));
    await act('search');
    await q.fill('<核查尾部>');
    assert.equal(await p.locator('#matches mark').first().innerText(),'<核查尾部>');
    await q.press('Escape');
    await p.locator('#modal').waitFor({state:'hidden'});
    assert.ok(await p.locator('.record-search').evaluate(el=>el === document.activeElement));
  });

  await test('分支操作菜单锚点、键盘、取消和草稿归属', async ({p,act}) => {
    await p.locator('#draft').fill('切换时继续保留');
    for (const width of [1360,952,390,320]) {
      await p.setViewportSize({width,height:800});
      await act('details');
      const menu = await p.locator('#modal').boundingBox();
      const anchor = await p.locator('.branch-menu-trigger').boundingBox();
      assert.ok(menu.y >= anchor.y + anchor.height && menu.y <= anchor.y + anchor.height + 10);
      assert.ok(menu.x >= 0 && menu.x + menu.width <= width);
      await p.keyboard.press('End');
      assert.ok(await p.locator('.menu-list a').evaluate(el=>el === document.activeElement));
      await p.keyboard.press('Home');
      await p.keyboard.press('ArrowDown');
      await p.keyboard.press('Enter');
      await p.locator('#branch-name').waitFor();
      await p.keyboard.press('Escape');
      await p.locator('#modal').waitFor({state:'hidden'});
      assert.ok(await p.locator('.branch-menu-trigger').evaluate(el=>el === document.activeElement));
      assert.equal(await p.locator('#draft').inputValue(),'切换时继续保留');
    }
  });

  await test('保留工具展开、输入焦点、上下文预览与空白禁发', async ({p,choose,act,chat,settle}) => {
    const draft = p.locator('#draft'), send = p.locator('.sendbtn');
    assert.ok(await send.isDisabled());
    await draft.fill('    ');
    assert.ok(await send.isDisabled());
    await p.locator('.chat-body summary').last().click();
    const tool = p.locator('.chat-body .tool-group[open]').filter({hasText:'src/api/list.ts'});
    await choose('tab','context');
    assert.match(await p.locator('.seg-entry').nth(1).innerText(),/接口约定 · 使用 next_cursor/);
    await act('return-chat');
    assert.ok(await tool.isVisible());
    await chat('接着排查');
    await draft.fill('补充要求');
    await settle();
    assert.ok(await tool.isVisible());
    assert.equal(await draft.inputValue(),'补充要求');
    assert.ok(await draft.evaluate(el=>el === document.activeElement));
    assert.ok(await send.isEnabled());
    await act('earlier');
    assert.ok(await tool.isVisible());
  });


  await test('回复按钮指向所在整段，保留后续段、草稿和原文', async ({p,act,branch,snapshot}) => {
    await p.evaluate(() => {
      const s = sNow(), sg = s.segments[bNow().path[1]];
      sg.records.push(record(s,'agent','同段的第二条响应。'));
      save();
      render();
    });
    const initial = await snapshot();
    const first = p.locator('.segment').first().locator('.message.agent').first();
    await p.locator('#draft').fill('保留原草稿');
    await act('reply-fork',first);
    assert.equal(await p.locator('#fork-point').inputValue(),initial.path[1]);
    assert.match(await p.locator('#fork-preview').innerText(),/第 2 段.*3 条记录/);
    await p.locator('#branch-name').fill('从对话分叉');
    await act('confirm-fork');
    assert.deepEqual((await snapshot()).path,initial.path.slice(0,2));
    assert.equal((await snapshot()).turns[1].at(-1).body,'同段的第二条响应。');
    await branch('前端实现');
    await act('reply-compress',first);
    for (const field of ['#range-from','#range-to']) assert.equal(await p.locator(field).inputValue(),initial.path[1]);
    assert.match(await p.locator('#range-preview').innerText(),/第 2 段.*3 条记录/);
    await p.keyboard.press('Escape');
    assert.deepEqual((await snapshot()).path,initial.path);
    await act('reply-compress',first);
    await act('apply-range');
    const after = await snapshot();
    assert.equal(after.turns[1][0].role,'summary');
    assert.equal(after.path[0],initial.path[0]);
    // Compression creates a new path for the suffix, with the same record IDs and bodies.
    assert.equal(after.path.length,initial.path.length);
    assert.deepEqual(after.turns[2],initial.turns[2]);
    assert.equal(await p.locator('#draft').inputValue(),'保留原草稿');
    await act('versions'); await act('past'); await act('return-chat');
    assert.equal(await p.locator('[data-act=reply-compress]').count(),0);
    assert.ok(await p.locator('[data-act=reply-fork]').count());
    assert.match(await p.locator('.chat-body').innerText(),/同段的第二条响应/);
  });

  await test('各类消息复制真实正文，保留换行和编号，不写系统剪贴板', async ({p,snapshot}) => {
    // Capture exactly the string handed to the browser, leaving the host clipboard untouched.
    await p.evaluate(() => {
      window.writes = [];
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
        writeText:async text=>{ window.writes.push(text); },
      }});
    });
    const before = await snapshot();
    for (const role of ['agent','user','branch']) {
      const item = p.locator('.message.'+role).last();
      const expected = before.turns.flat().filter(r=>r.role===role).at(-1);
      const copy = item.locator('.copy-message');
      await copy.click();
      assert.equal(await p.evaluate(()=>window.writes.at(-1)),expected.body);
      assert.equal(await copy.getAttribute('title'),'已复制');
      assert.equal(await item.locator('[data-act^=reply-]').count(),role==='agent'?2:0);
    }
    assert.deepEqual((await snapshot()).turns,before.turns);
  });

  await test('深层分支与长会话并存，左右栏分工、筛选、定位与草稿', async ({p,act,snapshot}) => {
    await p.goto(url+'?example=deep-branches');
    const last = await snapshot();
    assert.equal(last.name,'并发响应 · 兼容性');
    assert.ok(await p.locator('.current-project .session-row').count()>=17);
    assert.equal(await p.locator('.nav .branch-link').count(),5);
    assert.equal(await p.locator('.nav .branch-rails,.nav .branch-filters').count(),0);
    const starts = await p.evaluate(()=>['.project-name span','.session-row.current .session-name','.branch-name']
      .map(s=>Math.round(document.querySelector(s).getBoundingClientRect().left)));
    assert.deepEqual([starts[1]-starts[0],starts[2]-starts[1]],[18,18]);
    const names = await p.locator('.nav .branch-name').evaluateAll(els=>els.map(el=>el.getBoundingClientRect().x));
    assert.equal(new Set(names).size,1);
    assert.ok(await p.locator('.branch-row.is-active .branch-name').evaluate(el=>el.scrollWidth===el.clientWidth));
    await p.locator('#draft').fill('深层分支的输入');
    await act('relations');
    await p.locator('#tree-status').selectOption('stop');
    assert.ok(await p.locator('.tree-link').count());
    assert.equal(await p.locator('.tree-link:not(:has(.stop))').count(),0);
    await p.locator('#tree-query').fill('无匹配的名字');
    assert.ok(await p.getByText('没有匹配的分支').isVisible());
    await act('locate-branch');
    assert.equal(await p.locator('.tree-row.is-active .tree-link').getAttribute('data-id'),last.id);
    assert.ok(await p.locator('.tree-row.is-active small').isVisible());
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('#relations').count(),0);
    assert.equal(await p.locator('#draft').inputValue(),'深层分支的输入');
    await p.setViewportSize({width:1360,height:920});
    await act('all-branches');
    await p.locator('#tree-query').fill('复测');
    await p.locator('.branch-link').first().click();
    assert.equal(await p.locator('#tree-query').inputValue(),'');
    assert.equal(await p.locator('.tree-row.is-active .tree-link').getAttribute('data-id'),(await snapshot()).id);
    await p.locator('#tree-query').fill('并发响应 · 兼容性');
    await p.locator('#tree-query').press('Enter');
    assert.equal((await snapshot()).id,last.id);
    assert.equal(await p.locator('#draft').inputValue(),'深层分支的输入');
  },{viewport:{width:952,height:920}});

  await test('唯一会话根、从空上下文新建及从段末分叉的关系', async ({p,act,snapshot,fork}) => {
    const from = await snapshot();
    await fork('独立复查',0);
    const empty = await snapshot();
    assert.deepEqual(empty.path,[]);
    await act('details'); await act('tree-origin');
    assert.match(await p.locator('#modal').innerText(),/创建时所在分支[\s\S]*前端实现[\s\S]*会话起点/);
    await p.keyboard.press('Escape');
    await act('relations');
    const indent = link => link.evaluate(el=>el.closest('.tree-row').querySelectorAll('.rail').length);
    assert.equal(await indent(p.locator('.tree-row.is-active .tree-link')),0);
    assert.equal(await indent(p.locator('.tree-link').filter({hasText:'前端实现'})),1);
    await act('topology');
    const root = p.locator('.graph-root');
    assert.equal(await root.count(),1);
    assert.equal(await root.locator('strong').innerText(),'列表页改版');
    assert.equal(await root.locator('small').innerText(),'会话起点 · Ω');
    assert.equal(await root.getAttribute('data-act'),null);
    assert.equal(await p.locator('.graph-node').count(),5);
    assert.match(await p.locator('.graph-key').innerText(),/5 条分支/);
    const edges = p.locator('.graph-plane > svg > path');
    const first = await p.locator('.graph-node').filter({hasText:'需求梳理'}).getAttribute('data-id');
    assert.deepEqual(await edges.evaluateAll(list=>list.filter(e=>e.dataset.from==='Ω').map(e=>e.dataset.to)),[first,empty.id]);
    assert.equal(await edges.evaluateAll((list,id)=>list.find(e=>e.dataset.to===id).dataset.from,from.id),first);
    assert.equal(await p.locator('.graph-plane path.lineage').count(),1);
    assert.equal(await p.locator('.graph-plane path.lineage').getAttribute('data-to'),empty.id);
    await root.click();
    assert.ok(await p.locator('#modal').isVisible());
    const drift = await root.evaluate(node=>{
      const start = node.getBoundingClientRect();
      const clientX = Math.round(start.left + 32), clientY = Math.round(start.top + 20);
      for (let i = 0; i < 100; i++) node.dispatchEvent(new WheelEvent('wheel',{
        bubbles:true,cancelable:true,clientX,clientY,deltaY:-1
      }));
      const end = node.getBoundingClientRect(), ratio = end.width/start.width;
      return Math.hypot(end.left+(clientX-start.left)*ratio-clientX, end.top+(clientY-start.top)*ratio-clientY);
    });
    assert.ok(drift<1,'连续微量滚动后，指针下方的会话根应留在原位');
    assert.equal((await snapshot()).id,empty.id);
  });

  await test('拓扑区分分叉和实际消息方向，同向合并，取消后只保留已写入的消息', async ({p,act,branch})=>{
    await act('relations');
    await act('topology');
    const paths = p.locator('.graph-plane .message-links path');
    const routes = p.locator('#message-route');
    assert.equal(await paths.count(),1);
    assert.match(await routes.textContent(),/接口约定 → 前端实现 · 已写入 1/);
    const node = name => p.locator('.graph-node').filter({hasText:name}).getAttribute('data-id');
    assert.equal(await paths.getAttribute('data-from'),await node('接口约定'));
    assert.equal(await paths.getAttribute('data-to'),await node('前端实现'));
    assert.ok(await paths.getAttribute('marker-end'));
    await p.keyboard.press('Escape');
    for (const body of ['先做检查','再做复测']) {
      await act('direct');
      await p.locator('#target').selectOption({ label:'回归验证 · 已停止' });
      await p.locator('#direct-text').fill(body);
      await act('apply-direct');
    }
    await act('topology');
    assert.equal(await paths.count(),2);
    const target = routes.locator('option').filter({hasText:'前端实现 → 回归验证'});
    assert.match(await target.innerText(),/排队中 2/);
    await routes.selectOption(await target.getAttribute('value'));
    assert.equal(await paths.count(),1);
    assert.equal(await p.locator('.graph-plane > svg > path').count(),4);
    await p.keyboard.press('Escape');
    await branch('回归验证');
    await act('cancel-q');
    await act('drain');
    await act('topology');
    assert.match(await target.innerText(), /已写入 1$/);
  });
  async function openGraphWindow(context) {
    const graph = await context.newPage();
    graph.setDefaultTimeout(3500);
    await graph.goto(url);
    await graph.locator('[data-act="relations"]:visible').first().click();
    await graph.locator('[data-act="topology"]:visible').first().click();
    await graph.locator('#message-route').waitFor();
    return graph;
  }
  await test('拓扑默认展示新方向，显式筛选的方向在消息变化后保留', async ({p,act,context})=>{
    const graph = await openGraphWindow(context);
    const picker = graph.locator('#message-route');
    const arrows = graph.locator('.message-links path');
    assert.equal(await arrows.count(),1);
    for (const body of ['第一条消息','第二条消息']) {
      await act('direct');
      await p.locator('#target').selectOption({label:'回归验证 · 已停止'});
      await p.locator('#direct-text').fill(body);
      await act('apply-direct');
      const route = picker.locator('option').filter({hasText:'前端实现 → 回归验证'});
      if (body === '第一条消息') {
        await route.waitFor({state:'attached'});
        assert.equal(await arrows.count(),2);
        assert.match(await picker.locator('option:checked').innerText(),/全部消息/);
        await picker.selectOption(await route.getAttribute('value'));
      } else {
        await route.filter({hasText:'排队中 2'}).waitFor({state:'attached'});
        assert.match(await picker.locator('option:checked').innerText(),/前端实现 → 回归验证/);
        assert.equal(await arrows.count(),1);
      }
    }
  });
  await test('其他窗口新增分支和改名时，拓扑保留缩放与隐藏消息的选择', async ({p,act,context,fork})=>{
    const graph = await openGraphWindow(context);
    await act('zoom-in',graph);
    await graph.locator('#message-route').selectOption({label:'隐藏消息连线'});
    const zoom = await graph.locator('#zoom-label').innerText();
    const checkView = async name => {
      await graph.locator('.graph-node strong').filter({hasText:name}).waitFor();
      assert.equal(await graph.locator('#zoom-label').innerText(),zoom);
      assert.equal(await graph.locator('#message-route option:checked').innerText(),'隐藏消息连线');
      assert.equal(await graph.locator('.message-links path').count(),0);
    };
    await fork('新核对分支');
    await checkView('新核对分支');
    await act('rename-branch');
    await p.locator('#edit-name').fill('改名后的核对分支');
    await act('save-branch-name');
    await checkView('改名后的核对分支');
  });
  await test('拓扑打开时排队消息转为已写入，双向箭头独立且保留缩放', async ({p,act,branch,chat,settle})=>{
    await branch('接口约定');
    await chat('处理中');
    await branch('前端实现');
    await act('direct');
    await p.locator('#target').selectOption({label:'接口约定 · 执行中'});
    await p.locator('#direct-text').fill('请补充约定');
    await act('apply-direct');
    await act('relations');
    await act('topology');
    await act('zoom-in');
    const scale = await p.locator('#zoom-label').innerText();
    const pair = p.locator('#message-route option').filter({hasText:'前端实现 → 接口约定'});
    assert.match(await pair.innerText(),/排队中 1/);
    await settle();
    assert.match(await pair.innerText(),/已写入 1/);
    assert.equal(await p.locator('#zoom-label').innerText(),scale);
    const edges = await p.locator('.message-links path').evaluateAll(paths =>
      paths.map(path => [path.dataset.from,path.dataset.to]));
    assert.equal(edges.length,2);
    assert.deepEqual(edges[0],edges[1].reverse());
  });
  await test('拓扑覆盖真实分支与来源，缩放、定位、点击和窄屏退出', async ({p,act,snapshot}) => {
    await p.goto(url+'?example=large-tree');
    await p.locator('#draft').fill('图外的草稿');
    await act('relations'); await act('topology');
    assert.equal(await p.locator('.graph-node').count(),120);
    assert.equal(await p.locator('.graph-root').count(),1);
    assert.equal(await p.locator('.graph-plane > svg > path').count(),120);
    assert.equal(await p.locator('.graph-plane path.lineage[data-from="Ω"]').count(),1);
    assert.ok(await p.locator('.graph-node,.graph-root').evaluateAll(nodes=>{
      const rects=nodes.map(node=>node.getBoundingClientRect());
      return rects.every((r,i)=>rects.slice(i+1).every(o=>
        o.x>=r.right || o.right<=r.x || o.y>=r.bottom || o.bottom<=r.y));
    }));
    const canvas = p.locator('.graph-canvas');
    const box = await canvas.boundingBox();
    // Check the actual browser wheel path on a node away from the viewport center.
    const node = p.locator('.graph-node.active');
    const before = await node.boundingBox();
    const chatScroll = () => p.locator('.chat-body').evaluate(el=>el.scrollTop);
    const initialScroll = await chatScroll();
    const anchor = r => [r.x+r.width*.25, r.y+r.height*.25];
    const [x,y] = anchor(before);
    const checkAnchor = async () => {
      const [nx,ny] = anchor(await node.boundingBox());
      assert.ok(Math.abs(nx-x)<2 && Math.abs(ny-y)<2, '滚轮缩放后应保持鼠标指向的位置');
    };
    await p.mouse.move(x,y);
    await p.mouse.wheel(0,-100);
    await p.waitForFunction(()=>parseInt(document.querySelector('#zoom-label').textContent)>100);
    await checkAnchor();
    await p.mouse.wheel(0,100);
    await p.locator('#zoom-label').filter({hasText:/^100%$/}).waitFor();
    await checkAnchor();
    await p.mouse.wheel(0,-3000);
    await p.locator('#zoom-label').filter({hasText:/^160%$/}).waitFor();
    await p.mouse.wheel(0,3000);
    await p.locator('[data-act="zoom-out"]:disabled').waitFor();
    assert.equal(await chatScroll(),initialScroll);
    await act('center-tree');
    const left = await canvas.evaluate(el=>el.scrollLeft);
    await p.mouse.move(box.x + 12,box.y + 12);
    await p.mouse.down();
    await p.mouse.move(box.x + 82,box.y + 12,{steps:4});
    await p.mouse.up();
    assert.ok(await canvas.evaluate(el=>el.scrollLeft)<left-60);
    await act('fit-tree');
    const fit=await p.locator('#zoom-label').innerText();
    assert.ok(parseInt(fit)<100);
    await act('zoom-in');
    assert.ok(parseInt(await p.locator('#zoom-label').innerText())>parseInt(fit));
    await act('center-tree');
    assert.equal(await p.locator('#zoom-label').innerText(),'100%');
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('#draft').inputValue(),'图外的草稿');
    await p.setViewportSize({width:390,height:844});
    await act('topology');
    await p.locator('.graph-node').filter({hasText:'接口约定'}).click();
    assert.equal((await snapshot()).name,'接口约定');
    assert.equal(await p.locator('#relations').count(),0);
    assert.equal(await p.locator('#draft').inputValue(),'');
    assert.ok(await p.locator('#modal').isHidden());
  });


  await browser.close();
  console.log(checks.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) process.exitCode = 1;
}
suite().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
