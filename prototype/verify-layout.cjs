// Run alongside verify.cjs. This pass keeps motion enabled and uses only public UI actions.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const local = file => pathToFileURL(path.join(__dirname, file)).href;
const sizes = [[320,670], [390,844], [720,650], [721,650], [952,1032], [1360,920], [1440,960]];

async function checkSize(browser, width, height, colorScheme) {
  const page = await browser.newPage({viewport:{width,height}, colorScheme, reducedMotion:'no-preference'});
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const act = name => page.locator('[data-act="' + name + '"]:visible').first().click();
  const tab = name => page.locator('.tabs [data-id="' + name + '"]').click();
  const draft = page.locator('#draft');
  const escape = () => page.keyboard.press('Escape');
  const checks = [];
  async function inspect(name) {
    const issues = await page.evaluate(async () => {
      const dialogs = document.querySelectorAll('dialog[open], .composer-list:not([hidden]), .mobile-nav aside.nav');
      await Promise.all([...dialogs].flatMap(el => el.getAnimations().map(a => a.finished.catch(() => {}))));
      const targets = [
        'html', '#app', '.nav', '.navscroll', '.main', '.chatpanel', '.chatbar', '.chat-body',
        '.reading-column', '.composer', '.composer-list', '.dialog-head', '.dialog-body', '.dialog-foot',
        '#modal[open]', '.settings-pane', '#matches', '.topbar', '.context-head', '.queue', '.draft-box',
        '.font-row', '.theme-options', '.appearance-preview', '.size-stepper',
        '#relations', '#tree-results', '.message-actions', '.graph-bar', '.graph-messages', '.branch-filters',
        '.range-mode', '.tool-group', '.tool-item', '.log-lines', '.result-range',
      ];
      const wide = [...document.querySelectorAll(targets.join(','))]
        .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map(el => [el.className || el.id || el.tagName, el.scrollWidth - el.clientWidth]);
      const modal = document.querySelector('dialog[open]');
      if (modal) {
        const rect = modal.getBoundingClientRect();
        if (rect.x < 0 || rect.y < 0 || rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1)
          wide.push(['弹窗越界', rect.toJSON()]);
        if (modal.querySelector('#range-preview, .log-lines')) {
          for (const control of modal.querySelectorAll('.dialog-foot button, .dialog-foot input')) {
            const box = control.getBoundingClientRect();
            if (box.bottom > rect.bottom + 1 || box.top < rect.top - 1)
              wide.push(['操作区被裁切',control.innerText || control.id]);
          }
        }
      }
      return wide;
    });
    assert.deepEqual(issues, [], width + ' px / ' + name + ' ' + JSON.stringify(issues));
    checks.push(name);
  }
  try {
    await page.goto(local('index.html') + '?example=workspaces');
    assert.equal(await page.locator('html').getAttribute('data-theme'),colorScheme);
    await inspect('对话');
    await draft.fill('请核对 @');
    await page.locator('#composer-list').waitFor();
    await inspect('提及');
    await draft.fill('');
    await act('details');
    await inspect('分支操作');
    await act('fork');
    await inspect('创建分支');
    await escape();
    await tab('context');
    await inspect('上下文');
    for (const action of ['segment','compress','summary-send']) {
      await act(action);
      await inspect(action);
      if (action === 'compress') {
        await page.getByRole('radio',{name:'主动省略'}).check();
        await inspect('主动省略确认');
      }
      await escape();
    }
    await act('search');
    await page.locator('#query').fill('列表');
    await inspect('检索');
    await page.locator('#query').fill('这次列表改版');
    await act('hit');
    await page.locator('[data-act="hit-branch"]').first().waitFor();
    await inspect('共享记录的出处');
    await escape();
    await tab('chat');
    await act('source');
    await page.locator('[data-act="open-point"]').first().waitFor();
    await inspect('消息收发位置');
    await escape();
    if (width <= 720) await act('toggle-nav');
    await inspect('导航');
    await act('settings');
    await inspect('外观');
    await page.locator('.theme-card.dark').click();
    await page.locator('[name=bodySize]').selectOption('22');
    await page.locator('[name=codeSize]').selectOption('22');
    await inspect('深色大字预览');
    await page.locator('[data-restore]').click();
    await page.locator('.settings-category[data-id=models]').click();
    await inspect('模型');
    await page.locator('.settings-category').last().click();
    await inspect('归档');
    await escape();
    await act('new-session');
    await inspect('新任务');
    await draft.fill('先检查 /');
    await page.locator('#composer-list').waitFor();
    await inspect('技能');
    await page.goto(local('index.html') + '?example=large-tree');
    if (width <= 720) await act('toggle-nav');
    await inspect('分支目录');
    await act('all-branches');
    await inspect('右侧分支关系');
    await page.locator('#tree-query').fill('回归');
    await inspect('分支搜索结果');
    await act('topology');
    await inspect('分支拓扑');
    await act('fit-tree');
    await inspect('全部节点');
    await escape();
    await page.getByRole('button',{name:'关闭分支关系'}).click();
    await tab('context');
    await inspect('长上下文');
    const header = page.locator('.context-head');
    const top = await header.boundingBox();
    await page.locator('.chat-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
    assert.ok(Math.abs((await header.boundingBox()).y - top.y) <= 1, '上下文操作栏应保持可见');
    await page.goto(local('index.html'));
    await act('model');
    await page.getByText('原型验证条件').click();
    await page.locator('#request-test').selectOption('self');
    await act('set-model');
    await draft.fill('对比压缩前后');
    await draft.press('Enter');
    await act('details');
    await act('fork');
    await page.locator('#branch-name').fill('核对原文');
    await page.locator('#first-task').fill('检查保留的调用结果');
    await act('confirm-fork');
    await inspect('等待共享响应');
    await act('stop');
    await page.getByRole('button',{name:'恢复处理队列'}).waitFor();
    await inspect('仅恢复队列');
    await act('cancel-q');
    await page.getByRole('button',{name:'恢复分支'}).waitFor();
    await inspect('仅恢复分支');
    await act('resume-branch');
    if (width <= 720) await act('toggle-nav');
    await page.locator('.branch-link').filter({hasText:'前端实现'}).click();
    await act('replace-response');
    await inspect('共享响应等待写回');
    const notice = page.locator('.queue');
    assert.match(await notice.innerText(), /等待写回[\s\S]+中止共享执行/);
    assert.ok(await notice.evaluate(el => el.scrollHeight <= el.clientHeight+1), width + ' px 下停止提示被折叠');
    await act('stop');
    await draft.fill('待处理的补充任务');
    await draft.press('Enter');
    await page.getByRole('button',{name:'恢复处理队列'}).waitFor();
    await page.getByRole('button',{name:'继续',exact:true}).waitFor();
    await inspect('继续工作与恢复队列');
    await page.goto(local('index.html') + '?example=auto-compress');
    await draft.fill('继续分析');
    await draft.press('Enter');
    await page.getByText(/正在自动压缩/).waitFor();
    await inspect('自动压缩与排队消息');
    await act('stop');
    await act('cancel-q');
    await act('resume-branch');
    await draft.fill('长'.repeat(650));
    await draft.press('Enter');
    await page.getByText(/排队消息本身已超出容量/).waitFor();
    await inspect('输入超限与恢复操作');
    await page.goto(local('index.html') + '?example=tool-results');
    await draft.fill('继续排查');
    await draft.press('Enter');
    const group = page.locator('.chat-body .tool-group').first();
    await group.locator('summary').click();
    await inspect('已省略的历史原文');
    await page.locator('.message.agent [data-act=request-view]').last().click();
    const details = page.locator('#modal .tool-group');
    await details.locator('summary').click();
    await inspect('请求中的回查提示');
    await details.getByRole('button',{name:'查看已保存原文'}).click();
    await page.getByLabel('回查行号').fill('30');
    await inspect('回查与续读');
    assert.match(await page.locator('.selected-line').innerText(),/E104/);
    await act('recall-line');
    await inspect('回查请求草稿');
    await tab('context');
    await act('compress');
    await page.getByRole('radio',{name:'主动省略'}).check();
    await act('apply-range');
    await inspect('主动省略与排队');
    await page.goto(local('design-system.html'));
    await inspect('设计系统');
    await page.locator('#branches button').first().click();
    assert.equal(await page.locator('#branches button').first().getAttribute('aria-pressed'), 'true');
    await page.locator('.btn.primary').click();
    await inspect('预览');
    assert.deepEqual(errors, []);
    console.log(colorScheme + ' ' + width + ' × ' + height + ' · ' + checks.length + ' 项通过');
    return checks.length;
  } finally {
    await page.close();
  }
}

async function main() {
  const browser = await chromium.launch({executablePath:process.env.CHROME_BIN, headless:true});
  let total = 0;
  try {
    for (const mode of ['light','dark']) {
      for (const [width,height] of sizes) total += await checkSize(browser, width, height, mode);
    }
  } finally {
    await browser.close();
  }
  console.log(total + ' 项布局检查通过');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
