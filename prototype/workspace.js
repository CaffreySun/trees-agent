'use strict';
const $ = (s) => document.querySelector(s);
const E = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const btn = (label, a, data = '', cls = 'btn', icon = '') =>
  '<button type="button" class="' +
  cls +
  '" data-act="' +
  a +
  '" data-id="' +
  E(data) +
  '">' +
  (icon ? I(icon) : '') +
  E(label) +
  '</button>';
const ib = (label, a, icon, data = '', cls = 'ib') =>
  '<button type="button" class="' +
  cls +
  '" title="' +
  E(label) +
  '" aria-label="' +
  E(label) +
  '" data-act="' +
  a +
  '" data-id="' +
  E(data) +
  '">' +
  I(icon) +
  '</button>';
const option = (v, t, sel) =>
  '<option value="' + E(v) + '" ' + (v === sel ? 'selected' : '') + '>' + E(t) + '</option>';
const field = (n, html) => '<label class="field">' + n + html + '</label>';
const input = (id, v = '', placeholder = '', required = false) =>
  '<input id="' +
  id +
  '" value="' +
  E(v) +
  '" placeholder="' +
  E(placeholder) +
  '" ' +
  (required ? 'required' : '') +
  '>';
const select = (id, items, val) =>
  '<select id="' + id + '">' + items.map(([v, n]) => option(v, n, val)).join('') + '</select>';
const empty = (icon, msg) => '<div class="empty">' + I(icon) + '<p>' + E(msg) + '</p></div>';
const statePill = (b) =>
  '<span class="pill ' + b.state + '"><i class="dot"></i>' + statusNames[b.state] + '</span>';
const sidStored = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(VIEW_STORE) || '{}');
  } catch {
    return {};
  }
})();
let sid = getS(sidStored.s)?.id || getS(db.start.s)?.id || db.sessions[0]?.id;
let wb = db.workspaces.find((w) => w.id === sidStored.w)?.id || getS(sid)?.workspace || db.workspaces[0].id;
if (getS(sid)?.workspace !== wb || (getS(sid)?.archived && sidStored.s !== sid)) sid = db.sessions.find((x) => x.workspace === wb && !x.archived)?.id;
if (sidStored.s === null && sidStored.w === wb) sid = null;
let bid =
  getB(getS(sid) || { branches: [] }, sidStored.b)?.id ||
  getB(getS(sid) || { branches: [] }, db.start.b)?.id ||
  getS(sid)?.branches[0]?.id;
const deepLink = new URLSearchParams(location.search),
  linked = getS(deepLink.get('session'));
if (linked && getB(linked, deepLink.get('branch'))) {
  wb = linked.workspace;
  sid = linked.id;
  bid = deepLink.get('branch');
}
let tab = 'chat',
  pathOverride = null,
  pastOmitted = [],
  collapsed = false,
  mobileNav = false,
  searchState = {},
  formState = {},
  lastModalTrigger = null;
let sessionQuery = '';
const foldedProjects = new Set(sidStored.foldedProjects || []);
const lastSessions = sidStored.lastSessions || {};
const lastBranches = sidStored.lastBranches || {};
let earlierOpen = {};
const chatPages = {};
const draftMentions = sidStored.draftMentions || {};
let drafts = sidStored.drafts || {},
  skills = sidStored.skills || {},
  scrolls = {},
  scrollEnd = true;
let variant = new URLSearchParams(location.search).get('variant') || 'A',
  review = new URLSearchParams(location.search).has('variant');
collapsed = variant === 'B';
relationsOpen = variant === 'C' || deepLink.get('view') === 'tree';
const sNow = () => getS(sid),
  bNow = () => getB(sNow() || { branches: [] }, bid),
  wNow = () => db.workspaces.find((w) => w.id === wb);
const draftKey = () => bid || 'workspace:' + wb;
const startModels = sidStored.startModels || {};
const pathNow = () => pathOverride || bNow()?.path || [];
const omittedNow = () => pathOverride ? pastOmitted : bNow()?.omitted || [];
const roleName = (s, r) =>
  r.role === 'agent'
    ? 'Trees Agent'
    : r.role === 'summary'
      ? (r.automatic ? '自动压缩摘要' : '压缩摘要')
      : r.role === 'omission' ? '省略记录'
      : r.role === 'branch'
        ? getB(s, r.sender)?.name || '来源分支'
        : '你';
let toastTimer;
function notify(t) {
  const toast = $('#toast');
  toast.textContent = t;
  toast.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidePopover();
    toast.textContent = '';
  }, 3600);
}
function rememberView() {
  try {
    if (sid && bid) {
      lastBranches[sid] = bid;
      if (!sNow()?.archived) lastSessions[wb] = sid;
    }
    sessionStorage.setItem(VIEW_STORE, JSON.stringify({ s: sid || null, b: bid, w: wb, drafts, draftMentions, skills, startModels, lastBranches, lastSessions, foldedProjects: [...foldedProjects] }));
  } catch {}
}
function saveScroll() {
  const el = $('.chat-body');
  if (el) scrolls[bid + tab] = el.scrollTop;
}
function go(s, b) {
  saveScroll();
  if (sid !== s.id) {
    foldedSession = null;
    relationsOpen = false;
  }
  hidePicker();
  sid = s.id;
  wb = s.workspace;
  foldedProjects.delete(wb);
  bid = b.id;
  pathOverride = null;
  tab = 'chat';
  mobileNav = false;
  scrollEnd = scrolls[bid + tab] === undefined;
  closeModal();
  rememberView();
  render();
}
function openModal(title, body, footer = '', cls = '') {
  const d = $('#modal');
  if (!d.open) lastModalTrigger = document.activeElement;
  d.className = cls;
  d.innerHTML =
    '<div class="dialog-head"><h2 id="modal-title">' +
    E(title) +
    '</h2>' +
    ib('关闭', 'close', 'close') +
    '</div><div class="dialog-body stack">' +
    body +
    '</div>' +
    (footer ? '<div class="dialog-foot">' + footer + '</div>' : '');
  if (!d.open) d.showModal();
  const firstField = !d.classList.contains('agent-settings') &&
    d.querySelector('input:not(:disabled), textarea:not(:disabled), select:not(:disabled)');
  (firstField || d.querySelector('.dialog-head button')).focus({preventScroll:true});
}
function closeModal() {
  if ($('#modal').open) $('#modal').close();
}
function navItem(text, icon, a, id = '', style = '') {
  return (
    '<button class="navitem ' +
    style +
    '" data-act="' +
    a +
    '" data-id="' +
    E(id) +
    '">' +
    I(icon) +
    '<span class="grow">' +
    E(text) +
    '</span>' +
    (style === 'current' ? '<i class="dot"></i>' : '') +
    '</button>'
  );
}
function sessionActivity(s) {
  if (s.branches.some((b) => b.state === 'run')) return ['run', '运行中'];
  if (s.branches.some((b) => b.state === 'wait')) return ['wait', '等待响应'];
  return ['idle', '未运行'];
}
function sessionName(name) {
  const letters = Array.from(name);
  if (letters.length <= 10) return E(name);
  return '<span class="name-start">' + E(letters.slice(0,-4).join('')) +
    '</span><span class="name-end">' + E(letters.slice(-4).join('')) + '</span>';
}
function sessionRow(s) {
  const [state, label] = sessionActivity(s);
  const menu = $('#session-actions');
  const current = s.id === sid;
  const multi = current && s.branches.length > 1;
  const expanded = multi && foldedSession !== sid;
  const menuOpen = menu.matches(':popover-open') && menu.dataset.session === s.id;
  return '<div class="session-row' + (s.id === sid ? ' current' : '') + (menuOpen ? ' menu-open' : '') + '" data-session="' + E(s.id) + '">' +
    (multi ? '<button class="session-fold" data-act="fold-session" aria-label="' + E((expanded ? '收起' : '展开') + s.name + '的分支') +
      '" aria-expanded="' + expanded + '">' + I(expanded ? 'down' : 'chev') + '</button>' : '') +
    '<button class="navitem session-link" data-act="session" data-id="' + E(s.id) + '" aria-current="' +
    (s.id === sid ? 'page' : 'false') + '" aria-label="' + E(s.name) + '" aria-describedby="status-' + E(s.id) +
    '" title="' + E(s.name + ' · ' + label) + '"><span class="session-signal ' + state + '" aria-hidden="true"></span>' +
    '<span class="session-name">' + sessionName(s.name) + '</span></button>' +
    '<span class="session-state ' + state + (state === 'idle' ? ' sr-only' : '') + '" id="status-' + E(s.id) + '">' + label + '</span>' +
    '<span class="row-tools">' +
    ib('归档「' + s.name + '」', 'archive-session', 'archive', s.id, 'ib quick-archive') +
    '<button class="ib session-more" data-act="session-menu" data-id="' + E(s.id) +
    '" title="更多操作" aria-label="' + E(s.name) + '的更多操作" aria-haspopup="menu">' + I('more') + '</button></span></div>' + (expanded ? branchDirectory(s) : '');
}
function sessionRows() {
  const query = sessionQuery.trim().toLocaleLowerCase();
  const groups = db.workspaces.map((w) => {
    const matches = db.sessions.filter(s => !s.archived && s.workspace === w.id && s.name.toLocaleLowerCase().includes(query));
    if (query && !matches.length) return '';
    const expanded = !!query || !foldedProjects.has(w.id);
    return '<section class="project-group' + (w.id === wb ? ' current-project' : '') + '" data-project="' + E(w.id) + '"><div class="project-row">' +
      '<button class="ib folder-fold" data-act="fold-workspace" data-id="' + E(w.id) +
      '" aria-label="' + E((expanded ? '收起' : '展开') + w.name) + '" aria-expanded="' + expanded +
      '" ' + (query ? 'disabled' : '') + '>' + I(expanded ? 'down' : 'chev') + '</button>' +
      '<button class="project-name" title="' + E(w.dir) + '" data-act="pick-workspace" data-id="' + E(w.id) + '">' +
      I('folder') + '<span>' + E(w.name) + '</span></button>' +
      ib('「' + w.name + '」的项目配置', 'project-settings', 'settings', w.id, 'ib project-config') +
      ib('在「' + w.name + '」新建会话', 'new-session', 'plus', w.id, 'ib project-new') + '</div>' +
      (expanded ? '<div class="project-sessions">' + matches.map(sessionRow).join('') +
        (!matches.length ? '<p class="nav-empty">暂无会话</p>' : '') + '</div>' : '') + '</section>';
  });
  return groups.join('') || '<p class="nav-empty">没有匹配的会话</p>';
}
function nav() {
  return '<aside class="nav" aria-label="工作区与会话"><div class="brand" aria-label="Trees">' +
    wordmark() + '</div><label class="session-filter">' + I('search') +
    '<input type="search" id="session-filter" class="focus-field" aria-label="按名称查找会话" placeholder="查找会话" value="' +
    E(sessionQuery) + '"></label><div class="navtitle row spread"><h2>工作区</h2>' +
    ib('添加工作区', 'workspace', 'addFolder', '', 'ib add-project') +
    '</div><div class="navscroll" id="session-results">' + sessionRows() +
    '</div><div class="navbase">' + navItem('设置', 'settings', 'settings', 'appearance') + '</div></aside>';
}
function rememberBranch(s) {
  return getB(s, s.id === sid ? bid : lastBranches[s.id]) || getB(s, db.start.b) || s.branches[0];
}
function openProject(id) {
  const saved = getS(lastSessions[id]);
  const next = saved?.workspace === id && !saved.archived ? saved : db.sessions.find((s) => s.workspace === id && !s.archived);
  foldedProjects.delete(id);
  sessionQuery = '';
  if (next) { go(next, rememberBranch(next)); return; }
  openFirstTask(id);
}
function openFirstTask(id) {
  saveScroll();
  sessionQuery = '';
  foldedProjects.delete(id);
  wb = id;
  sid = bid = null;
  tab = 'chat';
  pathOverride = null;
  mobileNav = false;
  closeModal();
  rememberView();
  render();
  $('#draft')?.focus({preventScroll:true});
}
function showSessionMenu(s, trigger) {
  const menu = $('#session-actions');
  menu.hidePopover();
  const item = (label, a, icon) => btn(label, a, s.id, 'session-menu-item', icon).replace('<button ', '<button role="menuitem" ');
  menu.innerHTML = item('重命名', 'rename-session', 'edit') + item('归档', 'archive-session', 'archive') +
    item('删除会话…', 'delete-dialog', 'trash');
  menu.dataset.session = s.id;
  trigger.closest('.session-row').classList.add('menu-open');
  menu.setAttribute('aria-label', s.name + '的操作');
  menu.showPopover();
  const rect = trigger.getBoundingClientRect();
  const above = rect.bottom + menu.offsetHeight + 6 > innerHeight;
  menu.style.top = Math.max(6, above ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4) + 'px';
  menu.style.left = Math.max(6, Math.min(innerWidth - menu.offsetWidth - 6, rect.right - menu.offsetWidth)) + 'px';
  menu.querySelector('button').focus({ preventScroll: true });
}
function savedOutput(r, i, omitted, input) {
  const t = r.tools[i], page = t.page;
  const open = btn('查看已保存原文','saved-output',resultKey(r,i),'textact','book');
  if (input && omitted) return '<code>' + E(resultHint(r,i)) + '</code>' + open;
  const note = omitted ? '<div class="result-range">' + (pathOverride || !omittedNow().includes(resultKey(r,i))
    ? '当时已省略' : '本分支已省略') + '这项结果的正文，历史原文仍保留。</div>' : '';
  if (!page) return note + '<code>' + E(t.result) + '</code>';
  const more = page.end < page.total ? ' · 第 ' + (page.end + 1) + '–' + page.total + ' 行本次未返回' : ' · 已到末尾';
  return note + '<div class="result-range">' + (input ? '本轮输入' : '已保存') + pageRange(page) + more + '</div>' +
    '<code class="log-lines" data-result="' + E(resultKey(r,i)) + '" tabindex="0">' + E(t.result) + '</code>' + open;
}
function showSavedOutput(r, index) {
  const t = r?.tools?.[index];
  if (!t) return;
  const p = t.page, key = resultKey(r,index);
  const next = p && p.end < p.total ? p.end + 1 : null;
  const readOnly = sNow().archived || pathOverride;
  const busy = drafts[draftKey()]?.trim() || skills[draftKey()];
  const prepare = p && !readOnly && !busy;
  const lines = p ? t.result.split('\n').map(line => '<span>' + E(line) + '</span>').join('\n') : E(t.result);
  openModal('已保存的工具输出',
    prop('记录与结果', '<code>' + E(r.id) + '</code> · 结果 ' + (index + 1)) +
    prop('来源', E(t.input)) + prop('已保存', t.page ? pageRange(t.page) : '本次返回的正文') +
    (next ? prop('本次未返回', '第 ' + next + '–' + p.total + ' 行') : '') +
    '<pre class="log-lines" tabindex="0">' + lines + '</pre>' +
    (prepare ? '<p class="small muted">先填入「' + E(bNow().name) + '」的草稿，发送后再读取。回查不改变续读位置。</p>' :
      p && busy && !readOnly ? '<p class="small muted">已有草稿或已选技能，清空后可在这里填写回查或续读请求。</p>' : ''),
    prepare ? field('回查行号','<input id="recall-line" type="number" required min="' + p.start +
      '" max="' + p.end + '" value="' + p.start + '">') +
      btn('回查这一行','recall-line',key,'btn primary') +
      (next ? btn('从第 ' + next + ' 行续读','read-next',key) : '') : btn('关闭','close'),
    'wide-dialog output-dialog');
  const fieldLine = $('#recall-line');
  if (fieldLine) {
    const pre = $('#modal .log-lines');
    const markLine = () => {
      pre.querySelector('.selected-line')?.classList.remove('selected-line');
      const row = pre.children[fieldLine.valueAsNumber - p.start];
      if (!row) return;
      row.classList.add('selected-line');
      pre.scrollTop = row.offsetTop - (pre.clientHeight - row.offsetHeight) / 2;
    };
    fieldLine.addEventListener('input',markLine);
    markLine();
  }
}
function toolsHtml(r, omitted = omittedNow(), {input,source} = {}) {
  if (!r.tools?.length) return '';
  const failed = r.tools.filter(t => t.status === '失败').length;
  const running = r.tools.some(t => t.status === '执行中');
  const warning = r.tools.find(t => ['结果未知','已中止','确定未执行','未返回'].includes(t.status));
  const status = failed ? failed + ' 项失败' : running ? '执行中' : warning?.status;
  const hidden = r.tools.filter((t,i) => omitted.includes(resultKey(r,i))).length;
  return (
    '<details class="tool-group"><summary>' +
    I('terminal') +
    '<span>' + r.tools.length +
    ' 项工具调用 · ' +
    E([...new Set(r.tools.map((x) => x.name))].join('、')) +
    '</span>' + (status ? '<small class="tool-state ' + (failed ? 'failed' : running ? 'running' : 'warn') +
      '">' + E(status) + '</small>' : '') +
    (hidden ? '<small class="tool-state warn">已省略 ' + hidden + ' 项正文</small>' : '') + I('chev') + '</summary>' +
    r.tools
      .map(
        (t, i) =>
          '<div class="tool-item' + (t.status === '失败' ? ' failed' : '') + '"><b>' +
          E(t.name) +
          ' · ' +
          E(t.status) +
          '</b><code>' +
          E(t.input) +
          '</code>' + savedOutput(r, i, omitted.includes(resultKey(r,i)), input) +
          (t.replacement && t.replacement !== source ? btn('查看替换出处','source',t.replacement,'textact','history') : '') +
          (t.origin ? btn('查看查询出处 · ' + t.origin.rid, 'query-origin', r.id + '/' + i, 'textact', 'history') : '') +
          '</div>',
      )
      .join('') +
    '</details>'
  );
}
function messageActions(s,r,segmentId) {
  const agent = r.role === 'agent' && !s.archived;
  const column = r.role === 'user' ? ' outgoing' : '';
  const index = pathNow().indexOf(segmentId) + 1;
  const action = (name,act,icon,tip) =>
    '<button class="textact" data-act="' + act + '" data-id="' + E(r.id) +
      '" title="' + E(tip) + '">' + I(icon) + name + '</button>';
  return '<div class="message-actions' + column + '">' +
    (r.body ? ib('复制消息','copy-message','copy',r.id,'ib copy-message') : '') +
    (agent ? action('分叉','reply-fork','branch','从第 ' + index + ' 段末分叉') : '') +
    (agent && !pathOverride ? action('压缩','reply-compress','compress','压缩这条回复所在的第 ' + index + ' 段') : '') +
    (r.refs || r.sender ? btn('查看来源','source',r.id,'textact','link') : '') +
    (r.requestView ? btn('查看本轮输入','request-view',r.id,'textact','layers') : '') +
    (r.skill ? '<small>' + E(r.skill) + '</small>' : '') +
    '<time>' + E(r.time) + '</time></div>';
}

async function copyMessage(button) {
  const body = sNow()?.records[button.dataset.id]?.body;
  if (!body) return;
  try {
    await navigator.clipboard.writeText(body);
  } catch {
    // Some embedded/file previews restrict the Clipboard API. Preserve the exact text.
    const field = document.createElement('textarea');
    field.className = 'sr-only';
    field.value = body;
    document.body.append(field);
    field.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch {}
    field.remove();
    button.focus({preventScroll:true});
    if (!copied) {
      notify('浏览器未允许复制，请选中消息正文后手动复制。');
      return;
    }
  }
  if (!button.isConnected) return notify('消息已复制');
  button.classList.add('copied');
  button.innerHTML = I('check') + '<span class="sr-only" role="status">已复制</span>';
  button.title = '已复制';
  clearTimeout(button.restoreIcon);
  button.restoreIcon = setTimeout(() => {
    button.classList.remove('copied');
    button.innerHTML = I('copy');
    button.title = '复制消息';
  },1600);
}

function message(s, r, segmentId) {
  const av =
    r.role === 'agent' ? mark() : I(r.role === 'user' ? 'user' : isReplacement(r) ? 'layers' : 'branch');
  return (
    '<article class="message ' + r.role + '" tabindex="-1" id="rec-' +
    E(r.id) +
    '"><span class="avatar ' +
    r.role +
    '">' +
    av +
    '</span><div><div class="byline"><strong>' +
    E(roleName(s, r)) +
    '</strong>' +
    (r.live
      ? '<span class="pill run">生成中</span>'
      : r.interrupted
        ? '<span class="pill stop">中断</span>'
        : '') +
    (r.role === 'branch' ? '<span class="pill">分支消息</span>' : '') +
    '</div>' +
    toolsHtml(r) +
    '<div class="bubble ' +
    r.role +
    '">' +
    formatBody(r) +
    '</div>' +
    messageActions(s,r,segmentId) +
    '</div></article>'
  );
}
// Format identifiers only in generated prose. User text and mention offsets remain literal.
function prose(text) {
  return E(text).replace(/\b[A-Za-z]+(?:_[A-Za-z0-9]+)+\b/g, '<code>$&</code>');
}
function formatBody(r) {
  const lines = r.body.split('\n');
  if (r.role === 'user' || r.mentions?.length) return markMentions(r.body, r.mentions);
  if (r.role !== 'agent' || !lines.slice(1).some((v) => /^\d+\. /.test(v))) return prose(r.body);
  return (
    prose(lines[0]) +
    '<ol class="steps">' +
    lines
      .slice(1)
      .map((v) => '<li>' + prose(v.replace(/^\d+\. /, '')) + '</li>')
      .join('') +
    '</ol>'
  );
}
function conversation(s, b, path) {
  if (!path.length) return empty('chat', '这条分支的对话从这里开始。');
  const expanded = earlierOpen[b.id] || pathOverride;
  const firstSegment = expanded ? 0 : Math.max(0, path.length - 2);
  const count = path.slice(firstSegment).reduce((total, id) => total + s.segments[id].records.length, 0);
  const pageSize = 32,
    pages = Math.max(1, Math.ceil(count / pageSize));
  const page = (chatPages[b.id] = Math.min(chatPages[b.id] || 0, pages - 1));
  // Page from the newest end so opening long conversations stays bounded.
  const end = Math.max(0, count - page * pageSize),
    start = Math.max(0, end - pageSize);
  let offset = 0,
    body = '';
  for (let i = firstSegment; i < path.length && offset < end; i++) {
    const sg = s.segments[path[i]],
      next = offset + sg.records.length;
    if (next > start) {
      body +=
        '<section class="segment" data-seg="' +
        sg.id +
        '"><div class="segment-line"><span class="mono">' +
        String(i + 1).padStart(2, '0') +
        '</span>' +
        E(sg.title) +
        '</div>' +
        sg.records
          .slice(Math.max(0, start - offset), end - offset)
          .map((r) => message(s, s.records[r], sg.id))
          .join('') +
        '</section>';
    }
    offset = next;
  }
  const controls =
    path.length > 2 && !pathOverride
      ? '<div class="prior">' +
        btn(
          expanded ? '收起较早对话' : '查看前 ' + firstSegment + ' 段对话',
          'earlier',
          '',
          'textact',
          'history',
        ) +
        '</div>'
      : '';
  return (
    controls +
    (page + 1 < pages ? btn('更早的记录', 'chat-page', '1', 'textact', 'history') : '') +
    body +
    (page > 0 ? btn('更新的记录', 'chat-page', '-1', 'textact', 'arrow') : '')
  );
}
function contextView(s, b, path) {
  const rows = path.map((id, i) => {
    const sg = s.segments[id];
    const first = s.records[sg.records[0]];
    const preview = first ? roleName(s, first) + ' · ' + first.body.slice(0, 140) : '';
    return '<button class="entry seg-entry" data-act="segment" data-id="' + E(id) + '"><span class="seq">' +
      String(i + 1).padStart(2, '0') + '</span><span class="grow"><b>' + E(sg.title) +
      '</b><small>' + E(preview) + '</small></span><span class="record-count">' +
      sg.records.length + ' 条记录</span>' + I('chev') + '</button>';
  }).join('');
  const writable = !s.archived && path.length;
  return '<div class="context-head"><b>' + (pathOverride ? '过去的上下文' : '当前上下文') +
    ' · ' + path.length + ' 段</b><div class="context-tools">' +
    btn('历史版本', 'versions', '', 'textact', 'history') +
    (writable && !pathOverride ? btn('压缩整段', 'compress', '', 'btn', 'compress') : '') +
    (writable && s.branches.length > 1 ? btn('发送整段摘要', 'summary-send', '', 'btn', 'send') : '') +
    '</div></div>' + (rows || empty('layers', '这条分支还没有上下文段。'));
}
function sharedResponse(s, b) {
  const r = s?.records[b?.active];
  if (!r?.live) return;
  if (r.initiator !== b.id) {
    const name = getB(s, r.initiator)?.name;
    return {
      label: '停止本分支，保留共享执行',
      note: (b.state === 'stop' ? '本分支已暂停' : '等待共享响应结束') +
        ' · 「' + name + '」仍在执行',
    };
  }
  const count = s.branches.filter(x => x !== b && x.active === r.id).length;
  if (count) return {
    label: '停止本分支并中止共享执行',
    note: '另有 ' + count + ' 条分支共享本次响应。停止会中止共享执行。',
  };
}
function canDrain(b) {
  return b.queue.length > 0 && (b.state === 'stop' || (b.state === 'idle' && b.queuePaused));
}
function canResumeBranch(b) {
  return b.state === 'stop' && !b.resume && !b.queue.length;
}
function canContinue(b) {
  return b?.resume && !b.active && !b.request && !b.pending.some(j => j.type === 'compress');
}
function waitingForJob(b, job) {
  const previous = b.pending.slice(0,b.pending.indexOf(job)).findLast(j => j.type === 'compress');
  return previous?.omit ? '等待前一项省略' : '等待前一项压缩';
}
function queueHtml(s, b) {
  const shared = sharedResponse(s,b);
  const r = s.records[b.active];
  const step = r?.initiator === b.id && r.selfCompression;
  return (
    (step || shared ? '<div class="pending">' +
      (step ? '<div class="compression-step">分步演示 · ' +
        (step.replaced ? '已替换，等待写回 ' + btn('模拟写回结果', 'write-result', r.id, '') :
          (step.omit ? '主动省略本次响应 ' : '压缩本次响应 ') + btn('模拟替换成功', 'replace-response', r.id, '')) + '</div>' : '') +
      E(shared?.note) + '</div>' : '') +
    (b.request ? '<div class="pending">模型请求已发出 · 等待首个响应</div>' : '') +
    (b.fault
      ? '<div class="pending error">' +
        E(b.fault) +
        ' · ' +
        E(modelName(b.model)) +
        '。检查连接、改选模型或整理上下文后可继续。 ' +
        btn('检查模型', 'model', '', '') +
        '</div>'
      : '') +
    (canDrain(b)
      ? '<div class="pending">' + btn('恢复处理队列', 'drain', '', '') + '</div>'
      : '') +
    b.queue
      .map(
        (q) =>
          '<div class="pending row"><span class="grow">排队中 · ' +
          E(q.sender ? getB(s, q.sender)?.name : '你') +
          '　' +
          markMentions(q.body, q.mentions) +
          '</span>' +
          (q.actor === '用户' ? btn('取消', 'cancel-q', q.id, '') : '') +
          '</div>',
      )
      .join('') +
    b.pending
      .map(
        (j) =>
          '<div class="pending' + (j.error ? ' error' : '') + '">' +
          (j.automatic ? '正在自动压缩较早的记录，准备继续工作…' : j.error
            ? (j.omit ? '主动省略 · ' : '') + E(j.error) +
              ' ' +
              (j.phase === 'invalid' ? btn('重新选择', 'reselect-job', j.id, '') : btn('重试', 'retry-job', j.id, '')) +
              ' ' +
              btn('取消', 'cancel-job', j.id, '')
            : (j.phase === 'generating' ? '正在生成摘要 · ' : j.phase === 'queued' ? waitingForJob(b,j) + ' · ' : '等待当前响应结束 · ') +
              (j.omit ? '主动省略所选整段' : j.type === 'compress' ? '压缩所选整段' : '生成摘要消息')) +
          '</div>',
      )
      .join('')
  );
}
function availableSkills(w) {
  return ['code-review', ...w.skills].map((name, i) => ({
    name, source: i ? '项目' : '全局', path: (i ? w.dir : '~') + '/.agents/skills/' + name + '/SKILL.md',
  }));
}
function sizeDraft() {
  const el = $('#draft');
  if (!el) return;
  const submit = $('.composer .sendbtn');
  if (submit) submit.disabled = !el.value.trim();
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
  syncDraftMarks(el);
  positionPicker();
}
function composer(s, b) {
  if (pathOverride) return '<div class="historybar row spread">查看过去的上下文' +
    btn('回到当前', 'present', '', 'textact') + '</div>';
  if (s.archived) return '<div class="historybar row spread">已归档 · 此会话只读' +
    btn('返回已归档会话', 'settings', 'archives', 'textact') + '</div>';
  const queue = queueHtml(s, b);
  const feedback = queue ? '<div class="queue" aria-label="待处理消息">' + queue + '</div>' : '';
  if (tab === 'context') return feedback ? '<div class="context-feedback">' + feedback + '</div>' : '';
  return '<div class="composer-wrap">' + feedback + messageInput(b) + '</div>';
}

function stoppableWork(b) {
  if (!b || b.state === 'stop') return;
  return b.active || b.request?.id || b.pending.find(j => !j.error)?.id;
}
function messageInput(b) {
  const key = draftKey();
  updateBranchNames(key);
  const model = b?.model || firstTaskModel();
  const label = b ? '向' + b.name + '发送消息' : '在' + wNow().name + '开始任务';
  const placeholder = b ? '给「' + b.name + '」发消息，/ 命令与技能，@ 文件或分支' : '描述任务，/ 选择技能，@ 文件或目录';
  const skill = availableSkills(wNow()).find(x => x.name === skills[key]);
  const modelControl = b
    ? btn([db.models.find(m => m.id === model)?.provider, modelName(model)].filter(Boolean).join(' / '),
        'model', '', 'textact', 'model')
    : '<label class="start-model">' + I('model') + '<span class="sr-only">起始模型</span>' +
      '<select id="start-model">' + db.models.map(m => option(m.id, m.provider + ' / ' + m.name, model)).join('') +
      '</select>' + I('down') + '</label>';
  const work = stoppableWork(b);
  const recovery = canContinue(b) ? btn('继续', 'continue', '', 'textact', 'play') :
    b && canResumeBranch(b) ? btn('恢复分支', 'resume-branch', '', 'textact', 'play') : '';
  const executionControl = recovery + (work ? ib(sharedResponse(sNow(),b)?.label || '停止执行', 'stop', 'stop', work) : '');
  const submit = b ? ib('发送消息', 'send-draft', 'up', '', 'ib sendbtn') :
    '<button type="button" class="ib sendbtn" data-act="start-task" data-id="' + E(wb) +
    '" aria-label="发送任务" title="发送任务"' + (drafts[key]?.trim() ? '' : ' disabled') + '>' + I('up') + '</button>';
  return '<div class="composer"><div id="composer-list" class="composer-list" role="listbox" hidden></div>' +
    (skill ? '<div class="skill-chip" title="' + E(skill.path) + '">' + I('skill') + E(skill.name) +
      '<small>' + skill.source + '</small>' + ib('移除已选技能','clear-skill','close') + '</div>' : '') +
    '<label class="sr-only" for="draft">' + E(label) + '</label><div class="draft-box"><div id="draft-marks" aria-hidden="true"></div>' +
    '<textarea id="draft" rows="1" aria-controls="composer-list" aria-autocomplete="list" placeholder="' + E(placeholder) +
    '">' + E(drafts[key] || '') + '</textarea></div>' +
    '<div class="composer-foot"><div class="row">' + modelControl + '</div><div class="row">' +
    executionControl + submit + '</div></div></div>';
}
function firstTaskModel() {
  return startModels[wb] || wNow().model || db.defaultModel;
}
function firstTaskView() {
  return '<section class="start-workspace" aria-labelledby="start-title"><div class="start-content">' +
    '<h1 id="start-title">' + mark() + '<span>想在 ' + E(wNow().name) + ' 做什么？</span></h1>' +
    messageInput(null) + '</div></section>';
}


function branchMenu(s, b) {
  const windowLink = new URL('index.html', location.href);
  if (demoSuffix) windowLink.searchParams.set('example', example);
  windowLink.searchParams.set('session', s.id);
  windowLink.searchParams.set('branch', b.id);
  const actions = [
    b.origin && btn('查看分叉来源', 'tree-origin', '', 'entry', 'history'),
    !s.archived && btn('从此分支创建分支', 'fork', '', 'entry', 'branch'),
    !s.archived && s.branches.length > 1 && btn('发消息给其他分支', 'direct', '', 'entry', 'send'),
    !s.archived && btn('重命名分支', 'rename-branch', '', 'entry', 'edit'),
    '<a class="entry" href="' + E(windowLink.href) + '" target="_blank" rel="noopener">' + I('external') + '在新窗口打开此分支</a>',
  ];
  openModal('分支操作 · ' + b.name, '<div class="menu-list">' + actions.filter(Boolean).join('') + '</div>', '', 'branch-actions');
  placeBranchMenu();
  $('.menu-list .entry').focus({preventScroll:true});
}
function placeBranchMenu() {
  const menu = $('#modal.branch-actions[open]');
  if (!menu) return;
  const anchor = $('.branch-menu-trigger')?.getBoundingClientRect();
  if (!anchor) return closeModal();
  const x = Math.min(anchor.left, innerWidth - menu.offsetWidth - 10);
  const y = Math.min(anchor.bottom + 5, innerHeight - menu.offsetHeight - 10);
  menu.style.setProperty('--menu-x', Math.max(10, x) + 'px');
  menu.style.setProperty('--menu-y', Math.max(10, y) + 'px');
}

function prop(a, b) {
  return '<div class="property"><span>' + a + '</span><span>' + b + '</span></div>';
}
// Rendering also happens on model updates. Keep reading state separate from the model.
const disclosures = new Map();
function rememberTools() {
  const list = $('.chat-body[data-conversation]');
  if (!list) return;
  const key = list.dataset.conversation;
  const open = disclosures.get(key) || new Set();
  for (const detail of list.querySelectorAll('.message .tool-group')) {
    const record = detail.closest('.message').id;
    if (detail.open) open.add(record);
    else open.delete(record);
  }
  disclosures.set(key, open);
}
function render() {
  rememberTools();
  const previousBranch = $('#app').dataset.activeBranch;
  const oldTree = $('#tree-results');
  const treeScroll = oldTree?.scrollTop;
  const previousTab = $('.tab.active')?.dataset.id;
  const previousPosition = $('.tab.active')?.getBoundingClientRect();
  const queueScroll = $('.queue')?.scrollTop || 0;
  hidePicker();
  const s = sNow(),
    b = bNow(),
    app = $('#app');
  document.title = (s?.name || wNow().name + ' · 新任务') + ' · Trees';
  const currentScroll = scrolls[bid + tab],
    path = pathNow();
  if (!s || s.branches.length < 2) relationsOpen = false;
  app.className = [
    relationsOpen ? 'has-relations' : '',
    collapsed ? 'collapsed' : '',
    mobileNav ? 'mobile-nav' : '',
    variant === 'B' ? 'focus-layout' : '',
    review ? 'review' : '',
  ].join(' ');
  const top = '<header class="topbar"><div class="crumb">' +
    ib('切换会话导航', 'toggle-nav', 'menu') +
    '<span class="crumb-root">工作区</span><span class="sep crumb-root">/</span><span class="crumb-project" title="' +
    E(wNow().name) + '">' + E(wNow().name) + '</span>' +
    (s ? '<span class="sep">/</span><h1 title="' + E(s.name) + '">' + E(s.name) + '</h1>' : '') +
    '</div>' + (s ? '<div class="session-tools">' +
      '<button class="record-search" data-act="search" title="搜索本会话记录 (⌘/Ctrl K)" aria-label="搜索本会话记录">' + I('search') + '<span>搜索记录</span><kbd aria-hidden="true">' +
      (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K') + '</kbd></button>' + relationsToggle(s) + '</div>' : '') + '</header>';
  let content;
  if (s && b) {
    const tabs = '<nav class="tabs" aria-label="分支视图">' + [['chat','对话'], ['context','上下文']].map(([key, name]) =>
      '<button class="tab ' + (tab === key ? 'active' : '') + '" data-act="tab" data-id="' + key +
      '" aria-pressed="' + (tab === key) + '">' + I(key === 'chat' ? 'chat' : 'layers') + name + '</button>').join('') + '</nav>';
    const branchTitle = '<h2 title="' + E(b.name) + '">' + E(b.name) + '</h2>';
    const identity = '<div class="branch-heading"><span class="branch-symbol">' + I('branch') + '</span>' +
      branchTitle + statePill(b) +
      '<button class="branch-menu-trigger" data-act="details" aria-haspopup="dialog" title="分支操作" aria-label="分支操作">' +
      I('more') + '分支操作</button>' + '</div>';
    const bar = '<header class="chatbar">' + identity + tabs + '</header>';
    content = '<section class="chatpanel">' + bar +
      '<div class="chat-body"><div class="reading-column">' +
      (tab === 'chat' ? conversation(s, b, path) : contextView(s, b, path)) + '</div></div>' +
      composer(s, b) + '</section>';
  } else content = firstTaskView();

  const navScrollBefore = $('.navscroll')?.scrollTop || 0;
  app.innerHTML =
    nav() +
    '<button class="backdrop" aria-label="关闭导航" data-act="toggle-nav"></button><div class="shell">' +
    top +
    '<main class="main">' +
    content +
    '</main></div>' +
    (relationsOpen ? relationsPanel(s) : '') +
    (review
      ? '<div class="variant-switch">' +
        btn('‹', 'prev-variant', '', '') +
        ({ A: '工作台', B: '对话聚焦', C: '分支关系' }[variant] || '工作台') +
        btn('›', 'next-variant', '', '') +
        '</div>'
      : '');
  sizeDraft();
  app.dataset.activeBranch = bid || '';
  const sameBranch = previousBranch === app.dataset.activeBranch;
  if (previousTab && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const active = $('.tab.active');
    if (!sameBranch) {
      $('.branch-symbol')?.animate([{transform:'translateY(3px)',opacity:.35},{transform:'none',opacity:1}], {duration:180});
    } else if (active && tab !== previousTab) {
      const position = active.getBoundingClientRect();
      const dx = previousPosition.left - position.left;
      active.animate([{transform:'translateX(' + dx + 'px)'},{transform:'none'}],
        {duration:185,easing:'ease-out',pseudoElement:'::after'});
      $('.reading-column')?.animate([{opacity:.6},{opacity:1}], {duration:150});
    }
  }
  if (sameBranch && $('.queue')) $('.queue').scrollTop = queueScroll;
  $('.navscroll').scrollTop = navScrollBefore;
  const menu = $('#session-actions');
  if (menu.matches(':popover-open') && !document.querySelector('.menu-open .session-more')) menu.hidePopover();
  const narrow = matchMedia('(max-width:720px)').matches;
  const covering = relationsOpen && compactRelations.matches;
  $('.nav').inert = covering || (narrow ? !mobileNav : collapsed);
  $('.shell').inert = covering || (narrow && mobileNav);
  if (relationsOpen) {
    $('#tree-total').textContent = directory.count;
    if (sameBranch && oldTree) $('#tree-results').scrollTop = treeScroll;
    else $('.tree-row.is-active')?.scrollIntoView({block:'nearest'});
  }
  const box = $('.chat-body');
  if (!sameBranch && !$('.nav').inert) {
    const row = $('.branch-row.is-active') || $('.session-row.current');
    row?.scrollIntoView({block:'nearest'});
  }
  if (box) {
    if (tab === 'chat') {
      box.dataset.conversation = bid;
      const open = disclosures.get(bid);
      if (open?.size) {
        for (const detail of box.querySelectorAll('.message .tool-group')) {
          detail.open = open.has(detail.closest('.message').id);
        }
      }
    }
    box.scrollTop =
      tab === 'chat' && (scrollEnd || currentScroll === undefined) ? box.scrollHeight : currentScroll || 0;
    scrollEnd = false;
    box.onscroll = () => {
      scrolls[bid + tab] = box.scrollTop;
    };
  }
}
function refresh() {
  const focus = document.activeElement;
  const inputId = ['draft', 'session-filter', 'tree-query'].includes(focus?.id) ? focus.id : null;
  const caret = inputId ? [focus.selectionStart, focus.selectionEnd] : null;
  const navScroll = $('.navscroll')?.scrollTop || 0;
  const inputScroll = focus?.scrollTop || 0;
  const focusedTool = focus?.closest('.message')?.id;
  const focusedAction = focus?.closest('#app [data-act]');
  const wasPicking = picker;
  hidePicker();
  const el = $('.chat-body');
  // The chat and each expanded log have separate scroll positions.
  const logs = Array.from(el?.querySelectorAll('details[open] .log-lines') || [], log => ({
    key:log.dataset.result, top:log.scrollTop, hit:log.querySelector('.hit-term')?.textContent, focused:log === focus,
  }));
  saveScroll();
  let anchor;
  if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 35) scrollEnd = true;
  else if (el && tab === 'chat') {
    const top = el.getBoundingClientRect().top;
    const row = Array.from(el.querySelectorAll('.message')).find(r=>r.getBoundingClientRect().bottom > top);
    if (row) anchor = {id:row.id, offset:row.getBoundingClientRect().top - top};
  }
  render();
  for (const saved of logs) {
    const log = $('.chat-body .log-lines[data-result="' + CSS.escape(saved.key) + '"]');
    if (!log) continue;
    if (saved.hit) markHit(log,saved.hit.toLowerCase());
    log.scrollTop = saved.top;
    if (saved.focused) log.focus({preventScroll:true});
  }
  if ($('#modal').open) {
    $('.graph-canvas')?.updateTopology(sNow());
    refreshLiveDetails(sNow());
  }
  // A live segment may gain records while the confirmation form is open.
  if ($('#modal').open && formState?.source === bid) {
    if ($('#range-preview')) rangePreview();
    if ($('#fork-preview')) updateForkPreview();
  }
  if (anchor && $('.chat-body')) {
    const row = document.getElementById(anchor.id);
    const box = $('.chat-body');
    if (row) box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - anchor.offset;
  }
  if ($('.navscroll')) $('.navscroll').scrollTop = navScroll;
  const activeInput = inputId && document.getElementById(inputId);
  if (activeInput) {
    activeInput.focus({ preventScroll: true });
    activeInput.setSelectionRange(...caret);
    activeInput.scrollTop = inputScroll;
    if (inputId === 'draft') syncDraftMarks(activeInput);
    if (wasPicking && inputId === 'draft') updatePicker(activeInput, wasPicking);
  } else if (focusedTool && focus.matches('summary')) {
    document.getElementById(focusedTool)?.querySelector('summary')?.focus({preventScroll:true});
  } else if (focusedAction && !$('#modal').open) {
    const {act, id} = focusedAction.dataset;
    const target = '#app [data-act="' + CSS.escape(act) + '"]' + (id ? '[data-id="' + CSS.escape(id) + '"]' : '');
    $(target)?.focus({preventScroll:true});
  }
}

function showFork(start = null, sourcePath = pathNow()) {
  const s = sNow(),
    b = bNow();
  if (!s || s.archived) return;
  formState = { type: 'fork', source: b.id, path: [...sourcePath], omitted:omittedNow() };
  const p = formState.path,
    current = start || p.at(-1) || 'empty';
  openModal(
    start === 'empty' ? '新建分支' : '创建分支',
    field('分支名称', input('branch-name', '', '例如：分页验证', true)) +
      (start === 'empty' ? '' : field(
        '分叉位置',
        select(
          'fork-point',
          [
            ['empty', '不选择 · 空上下文'],
            ...p.map((id, i) => [id, '第 ' + (i + 1) + ' 段末 · ' + s.segments[id].title]),
          ],
          current,
        ),
      )) +
      '<p class="note" id="fork-preview" aria-live="polite"></p>' +
      field(
        '新分支模型',
        select(
          'new-model',
          db.models.map((m) => [m.id, m.provider + ' / ' + m.name]),
          b.model,
        ),
      ) +
      field(
        '<span>第一条任务消息 <small>（可选）</small></span>',
        '<textarea id="first-task" rows="2" placeholder="留空即可只创建分支"></textarea>',
      ),
    btn('取消', 'close') + btn('创建分支', 'confirm-fork', '', 'btn primary', 'branch'),
  );
  updateForkPreview();
  $('#branch-name').focus();
}
function updateForkPreview() {
  const p = formState.path,
    idx = p.indexOf($('#fork-point')?.value);
  $('#fork-preview').textContent =
    idx < 0
      ? '新分支从空上下文开始。'
      : '沿用「' + bNow().name + '」从开头到第 ' + (idx + 1) + ' 段末的全部记录。' +
        '第 ' + (idx + 1) + ' 段包含 ' + sNow().segments[p[idx]].records.length + ' 条记录。';
}
function targets(s, b) {
  return s.branches.filter((x) => x.id !== b.id).map((x) => [x.id, x.name + ' · ' + statusNames[x.state]]);
}
function rangeDialog(type, initial = null, reselect = null) {
  const s = sNow(),
    b = bNow(),
    p = [...pathNow()];
  if (!p.length) {
    notify('当前上下文为空，请先发送消息。');
    return;
  }
  if (type === 'summary' && !targets(s, b).length) {
    notify('同一会话内需要另一条分支作为接收方。');
    return;
  }
  const choices = p.map((id, i) => [id, String(i + 1).padStart(2, '0') + ' · ' + s.segments[id].title]);
  formState = { type, path: p, source: b.id, reselect: reselect?.id };
  openModal(
    type === 'compress' ? '压缩上下文' : '选段发送摘要',
    (type === 'summary' ? field('接收分支', select('target', targets(s, b), '')) : '') +
      '<div class="range-fields">' +
      field('起始段', select('range-from', choices, initial || p.at(-1))) +
      field('结束段', select('range-to', choices, initial || p.at(-1))) +
      '</div>' +
      (type === 'compress' ?
        '<fieldset class="range-mode"><legend>处理方式</legend>' +
        '<label><input type="radio" name="replace" value="summary" checked>生成摘要</label>' +
        '<label><input type="radio" name="replace" value="omit">主动省略</label></fieldset>' : '') +
      '<p class="note" id="range-preview" aria-live="polite"></p>' +
      '<div id="summary-options" class="stack">' +
      field(
        '<span>摘要重点 <small>（可选）</small></span>',
        '<textarea id="summary-focus" rows="2" placeholder="例如：保留分页字段和失败重试条件"></textarea>',
      ) +
      '<details class="small muted"><summary>原型验证条件</summary><label><input type="checkbox" id="slow-summary"> 模拟耗时生成（6 秒）</label>' +
      (type === 'compress'
        ? '<br><label><input type="checkbox" id="fail-cap"> 模拟摘要模型容量不足</label>'
        : '') +
      '</details></div>',
    btn('取消', 'close') +
      btn(type === 'compress' ? '确认压缩' : '生成并发送', 'apply-range', '', 'btn primary'),
  );
  if (reselect) {
    $('#summary-focus').value = reselect.focus || '';
    if (reselect.omit) $('input[value="omit"]').checked = true;
  }
  rangePreview();
}
// Continuing an interrupted turn copies its segment for the new branch path.
// A compression selected before that copy follows the same nodes until confirmation.
function rangePath() {
  const p = formState.path;
  if (formState.type !== 'compress') return p;
  const s = sNow(), old = s.segments[p.at(-1)], next = s.segments[bNow().path[p.length - 1]];
  if (!next || next === old || !old.records.length) return p;
  const unchanged = old.records.every((rid,i) =>
    next.records[i] === rid && nodePoint(next, rid) === nodePoint(old, rid));
  return unchanged ? [...p.slice(0,-1), next.id] : p;
}
function rangePreview() {
  const p = formState.path,
    a = p.indexOf($('#range-from').value);
  const z = $('#range-to');
  for (const opt of z.options) opt.disabled = opt.index < a;
  if (p.indexOf(z.value) < a) z.value = p[a];
  const end = p.indexOf(z.value),
    n = end - a + 1;
  const range = n === 1 ? '第 ' + (a + 1) + ' 段' : '第 ' + (a + 1) + ' 至 ' + (end + 1) + ' 段';
  const key = a + '/' + end;
  // Only an actual range change should update the sender's source. Repainting
  // after another window writes a response must not expand the selection.
  if (formState.type === 'summary' && formState.selection !== key) {
    formState.selection = key;
    formState.omitted = omittedNow();
    formState.tailRecords = [...sNow().segments[p.at(-1)].records];
  }
  const records = rangePath().slice(a,end + 1).reduce((total,id) =>
    total + (id === p.at(-1) && formState.tailRecords
      ? formState.tailRecords.length : sNow().segments[id].records.length), 0);
  const source = '「' + bNow().name + '」的' + range + '（共 ' + records + ' 条记录）';
  if (formState.type === 'compress') {
    const omit = $('input[name="replace"]:checked').value === 'omit';
    $('#summary-options').hidden = omit;
    $('#modal [data-act="apply-range"]').textContent = omit ? '确认省略' : '确认压缩';
    $('#range-preview').textContent = omit
      ? '将' + source + '替换为一条省略提示。保留原文和出处，不生成摘要。'
      : '将' + source + '整段替换为摘要。仍可从摘要查看原文。';
  } else {
    $('#range-preview').textContent = '概括' + source + '，只将摘要消息写入「' + getB(sNow(), $('#target').value).name + '」。';
  }
}
function directDialog() {
  const s = sNow(),
    b = bNow();
  if (!targets(s, b).length) {
    notify('请先在会话内创建另一条分支。');
    return;
  }
  openModal(
    '发给其他分支',
    field('接收分支', select('target', targets(s, b), '')) +
      field(
        '消息正文',
        '<textarea id="direct-text" rows="3" required placeholder="写下要告诉另一条分支的内容"></textarea>',
      ) +
      '<p class="hint">发送位置取确认时「' +
      E(b.name) +
      '」的末尾。</p>',
    btn('取消', 'close') + btn('确认发送', 'apply-direct', '', 'btn primary', 'send'),
  );
}
// A record can survive several different prefixes. Keep the actual sending or
// receiving point when offering to open it, even if a newer copy is available.
const sameOmissions = (a = [], b = []) => a.length === b.length && a.every((key,i) => key === b[i]);
function locationForPoint(s, branchId, point, atPoint) {
  const b = getB(s, branchId);
  if (!b || !point) return;
  const rid = point.split('/')[1];
  for (const view of [b, ...b.versions]) {
    let {path,omitted} = view;
    const id = path.find(k => s.segments[k].records.includes(rid) && nodePoint(s.segments[k], rid) === point);
    if (!id) continue;
    // A later request can change a result on the original prefix without moving the point.
    if (atPoint && !sameOmissions(atPoint,omitted)) {
      const prefix = path.slice(0,path.indexOf(id) + 1);
      if (!sameOmissions(atPoint,omittedOn(s,prefix,omitted))) {
        path = prefix;
        omitted = atPoint;
      }
    }
    return {branch:branchId, path, tip:tailPoint(s,path), id, rid, omitted};
  }
}
function pointLink(s, branchId, point, message, side) {
  if (point === 'Ω') return '会话起点';
  if (!point || !branchId) return '位置未知';
  const rid = point.split('/')[1];
  if (!locationForPoint(s, branchId, point)) return '<code>' + E(rid) + '</code>';
  return btn(rid + ' · 查看原处', 'open-point', [branchId,point,message,side].join('/'), 'textact', 'history');
}
function showSource(rid) {
  const s = sNow(),
    r = s.records[rid];
  if (!r) return;
  let body = '<div class="note">' + E(r.body) + '</div>';
  const target = s.transfers.find(t => t.record === rid);
  if (r.sender)
    body +=
      prop('发送分支', E(getB(s, r.sender)?.name)) +
      (target ? prop('接收分支', E(getB(s, target.to)?.name)) : '') +
      prop('发起人', E(r.actor)) +
      prop('发送位置', pointLink(s, r.sender, r.sendPoint, rid, 'sentWith')) +
      prop('首次写入位置', pointLink(s, target?.to, r.receivePoint, rid, 'receivedWith'));
  if (r.refs) {
    const f = r.refs;
    body +=
      '<h3>引用原文 · ' +
      (f.records ? f.records.length + ' 条记录' : f.ids.length + ' 个整段') +
      '</h3>' +
      f.ids.map((id) => segmentDetails(s, id, f.records, f.omitted || [], rid)).join('') +
      btn('在引用原文中检索', 'search-ref', rid, 'textact', 'search') +
      btn('查看当时的上下文', 'open-ref', rid, 'btn', 'history');
  }
  openModal(r.role === 'omission' ? '省略记录的来源' : r.role === 'summary' ? '压缩摘要的来源' : '分支消息的来源', body);
}
function responseStatus(r) {
  return r.live ? ' · 响应进行中' : r.interrupted ? ' · 响应已中断' : '';
}
function recordDetails(s, r, omitted, source) {
  return '<small class="muted">' +
    E(r.sender ? '来自 ' + roleName(s, r) : roleName(s, r)) +
    ' · ' + E(r.time) + ' · <code>' + E(r.id) + '</code>' +
    responseStatus(r) +
    '</small><p>' + markMentions(r.body, r.mentions) + '</p>' + toolsHtml(r, omitted, {source}) +
    (r.refs || r.sender ? btn('继续查看来源', 'source', r.id, 'textact', 'link') : '');
}
// Only the live record changes. Leave the surrounding selection and dialog intact.
function refreshLiveDetails(s) {
  for (const row of document.querySelectorAll('#modal [data-live-record]')) {
    const r = s?.records[row.dataset.liveRecord];
    if (!r) continue;
    const expanded = row.querySelector('.tool-group')?.open;
    const focused = row.querySelector('summary:focus');
    row.innerHTML = recordDetails(s, r, undefined, row.dataset.source);
    const tools = row.querySelector('.tool-group');
    if (expanded && tools) tools.open = true;
    if (focused) row.querySelector('summary')?.focus({preventScroll:true});
    if (!r.live) delete row.dataset.liveRecord;
  }
}
function segmentDetails(s, id, only = null, omitted = omittedNow(), source = '') {
  const sg = s.segments[id];
  return (
    '<section class="refbox"><b>' +
    E(sg.title) +
    '</b>' +
    sg.records
      .filter((k) => !only || only.includes(k))
      .map((k) => {
        const r = s.records[k];
        const live = r.live ? ' data-live-record="' + E(k) + '" data-source="' + E(source) + '"' : '';
        return '<div class="sample"' + live + '>' + recordDetails(s,r,omitted,source) + '</div>';
      })
      .join('') +
    '</section>'
  );
}
function showPast(b, p, omitted = []) {
  saveScroll();
  bid = b.id;
  pathOverride = [...p];
  pastOmitted = omitted;
  tab = 'context';
  scrollEnd = false;
  closeModal();
  rememberView();
  render();
}
function versionName(b, index) {
  const v = b.versions[index];
  // Older workspaces have summary versions only.
  return '第 ' + (v.number ?? b.versions.length - index) + (v.omit ? ' 次省略前' : ' 次压缩前');
}
function versions() {
  const b = bNow();
  openModal(
    '上下文历史版本',
    '<p class="hint">压缩和主动省略分别计次。进入旧版本可阅读原文、从段末分叉或选段发送。</p>' +
      btn('当前上下文 · ' + b.path.length + ' 段', 'present', '', 'entry') +
      (b.versions.length
        ? b.versions
            .map((v, i) =>
              btn(
                versionName(b, i) + ' · ' + v.time + ' · ' + v.path.length + ' 段',
                'past',
                v.id,
                'entry',
                'history',
              ),
            )
            .join('')
        : empty('history', '当前分支还没有历史版本。')),
  );
}
function searchDialog(ref = null) {
  if (!sNow()) {
    notify('请先打开一个会话。');
    return;
  }
  const p = [...pathNow()];
  searchState = { results: [], ref, includeRefs: false, rangePath: p, rangeOmitted:omittedNow() };
  openModal(
    '搜索记录 · ' + sNow().name,
    '<label class="query-field">' + I('search') +
      '<input id="query" type="text" inputmode="search" class="focus-field" autocomplete="off" aria-label="关键词或记录编号" ' +
      'placeholder="搜索消息、工具输出或记录编号"></label>' +
      '<div class="search-options">' +
      select('scope', [
        ...(ref ? [['ref', '所选引用原文']] : []),
        ['all', '整个会话'],
        ['branch', bNow().name + ' · 当前上下文'],
        ['range', (pathOverride ? '正在查看的历史' : bNow().name) + ' · 连续整段'],
      ], ref ? 'ref' : 'all').replace('<select ', '<select aria-label="范围" ') +
      '<label><input type="checkbox" id="include-refs">包含引用原文</label></div><div id="search-range" hidden>' +
      field(
        '起始段',
        select(
          'find-from',
          p.map((v, i) => [v, i + 1 + ' · ' + sNow().segments[v].title]),
          p[0],
        ),
      ) +
      field(
        '结束段',
        select(
          'find-to',
          p.map((v, i) => [v, i + 1 + ' · ' + sNow().segments[v].title]),
          p.at(-1),
        ),
      ) +
      '</div><div id="matches" class="listrows"></div>',
    '',
    'search-dialog',
  );
  searchResults();
  $('#query').focus();
}
function searchResults() {
  const s = sNow(),
    b = bNow(),
    needle = $('#query').value.trim().toLowerCase(),
    scope = $('#scope').value,
    expanded = scope === 'all' || searchState.includeRefs;
  $('#include-refs').checked = expanded;
  $('#include-refs').disabled = scope === 'all';
  $('#search-range').hidden = scope !== 'range';
  if (!needle) {
    searchState.results = [];
    $('#matches').innerHTML = empty('search', '输入关键词，查找对话和工具输出。');
    return;
  }
  const hits = new Map(), expandedRefs = new Set();
  function inspect(branch, path, ids, omitted, only = null) {
    const selected = [...path];
    const tip = tailPoint(s, selected);
    const subset = only && new Set(only);
    for (const id of ids) {
      const sg = s.segments[id];
      const whole = !subset || sg.records.every(rid => subset.has(rid));
      for (const rid of sg.records) {
        if (subset && !subset.has(rid)) continue;
        const r = s.records[rid];
        const prior = hits.get(rid);
        if (!prior?.locations.some(h => h.branch === branch && h.tip === tip && sameOmissions(h.omitted,omitted))) {
          // Match visible fields separately so the result can point to the exact tool or line.
          const fields = [
            {text:r.body}, {text:rid, source:'记录编号'},
          ];
          if (whole) fields.push({text:sg.title, source:'段名'});
          (r.tools || []).forEach((tool, index) => {
            for (const value of [tool.name, tool.input, tool.result, tool.status]) {
              if (value != null) fields.push({text:String(value), tool:index, source:tool.name});
            }
          });
          // Previously copied exact points remain searchable only at that position.
          const match = fields.find(f => f.text.toLowerCase().includes(needle)) ||
            (needle === nodePoint(sg, rid).toLowerCase() && {text:rid, source:'原位置'});
          if (match) {
            const location = { branch, path:selected, tip, id, rid, match, omitted };
            if (prior) prior.locations.push(location);
            else hits.set(rid, { ...location, locations:[location] });
          }
        }
        if (expanded && r.refs && !expandedRefs.has(rid)) {
          expandedRefs.add(rid);
          inspect(r.refs.branch, r.refs.path, r.refs.ids, r.refs.omitted, r.refs.records);
        }
      }
    }
  }
  if (scope === 'ref') {
    const f = searchState.ref;
    inspect(f.branch, f.path, f.ids, f.omitted, f.records);
  } else if (scope === 'all') {
    for (const br of s.branches) {
      inspect(br.id, br.path, br.path, br.omitted);
      for (const v of br.versions) inspect(br.id, v.path, v.path, v.omitted);
    }
  } else if (scope === 'range') {
    const p = searchState.rangePath,
      a = p.indexOf($('#find-from').value),
      zi = $('#find-to');
    for (const o of zi.options) o.disabled = o.index < a;
    if (p.indexOf(zi.value) < a) zi.value = p[a];
    inspect(b.id, p, p.slice(a, p.indexOf(zi.value) + 1), searchState.rangeOmitted);
  } else inspect(b.id, b.path, b.path, b.omitted);
  searchState.results = [...hits.values()];
  searchState.needle = needle;
  searchState.page = 0;
  renderSearchMatches(s);
}
function excerpt(text, query) {
  const pos = text.toLowerCase().indexOf(query);
  const start = text.length <= 90 || pos < 36 ? 0 : pos - 25;
  const end = Math.min(text.length, Math.max(start + 90, pos + query.length + 32));
  return (start ? '…' : '') + E(text.slice(start, pos)) +
    '<mark>' + E(text.slice(pos, pos + query.length)) + '</mark>' +
    E(text.slice(pos + query.length, end)) + (end < text.length ? '…' : '');
}
function renderSearchMatches(s) {
  const list = searchState.results;
  const part = pageSlice(list, searchState, 'page');
  const needle = $('#query').value.trim().toLowerCase();
  const rows = part.items.map((h, i) => {
    const r = s.records[h.rid];
    return '<button class="entry" data-act="hit" data-id="' + (part.page * branchPageSize + i) +
      '"><small><span>' + E(getB(s, h.branch)?.name) + ' / ' + E(s.segments[h.id].title) +
      ' · ' + E(h.match.source || roleName(s, r)) +
      (h.locations.length > 1 ? ' · ' + h.locations.length + ' 处' : '') +
      '</span><code>' + E(r.id) + '</code></small>' +
      excerpt(h.match.text, h.match.source === '原位置' ? h.rid.toLowerCase() : needle) + '</button>';
  }).join('');
  $('#matches').innerHTML = list.length ? '<div class="hint"><b role="status">' + list.length +
    ' 条匹配记录</b><span>↑ ↓ 选择　回车定位</span></div>' + rows + pager(part, 'search-page') :
    empty('search', '此范围内没有匹配记录。');
  $('#matches').scrollTop = 0;
  $('#matches .entry')?.classList.add('is-current');
}
function searchKeys(e) {
  if (!$('#modal.search-dialog[open]') || !e.target.matches('#query, #matches .entry')) return false;
  if (!['ArrowDown','ArrowUp','Enter'].includes(e.key)) return false;
  e.preventDefault();
  const rows = Array.from(document.querySelectorAll('#matches .entry'));
  if (!rows.length) return true;
  const current = $('#matches .is-current');
  if (e.key === 'Enter') {
    if (!e.repeat) (e.target.closest('.entry') || current || rows[0]).click();
    return true;
  }
  const index = rows.indexOf(e.target.id === 'query' ? current : e.target);
  const next = rows[(index + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length];
  current?.classList.remove('is-current');
  next.classList.add('is-current');
  if (e.target.id !== 'query') next.focus({preventScroll:true});
  next.scrollIntoView({block:'nearest'});
  return true;
}
// Keep the highlight out of persisted records and preserve any existing inline formatting.
function markHit(container, needle) {
  if (!container || !needle) return null;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode;
    const offset = text.data.toLowerCase().indexOf(needle);
    if (offset < 0) continue;
    const range = new Range();
    range.setStart(text, offset);
    range.setEnd(text, Math.min(text.length, offset + needle.length));
    const mark = document.createElement('mark');
    mark.className = 'hit-term';
    range.surroundContents(mark);
    return mark;
  }
  return null;
}
function locationTitle(s, h) {
  const b = getB(s, h.branch);
  const name = s.branches.some(x => x !== b && x.name === b.name) ? b.name + ' (' + b.id + ')' : b.name;
  if (tailPoint(s, b.path) === h.tip && sameOmissions(b.omitted,h.omitted)) return name + ' · 当前上下文';
  const i = b.versions.findIndex(v => tailPoint(s, v.path) === h.tip && sameOmissions(v.omitted,h.omitted));
  if (i >= 0) return name + ' · ' + versionName(b, i);
  // A quoted prefix may stop before the end of a saved path.
  const original = locationForPoint(s, b.id, h.tip);
  const context = original ? locationTitle(s, original) : name;
  return context + ' · 引用时截至 ' + h.tip.split('/')[1];
}
function showHit(h, needle = searchState.needle) {
  const s = sNow(),
    br = getB(s, h.branch);
  // The first response may have extended the final segment since the search.
  // Restore only an exact match for the original endpoint, including its prefix.
  const last = h.path?.at(-1), prior = s.segments[last]?.beforeResponse;
  if (prior && tailPoint(s, [prior]) === h.tip)
    h = { ...h, path: [...h.path.slice(0, -1), prior], id: h.id === last ? prior : h.id };
  if (!br || !h.path?.includes(h.id) || !s.segments[h.id]?.records.includes(h.rid) ||
      h.path.some(id => !s.segments[id]) || tailPoint(s, h.path) !== h.tip) {
    notify('这份上下文已变化，请重新查询。');
    return;
  }
  const belongs = tailPoint(s, br.path) === h.tip && br.path.includes(h.id) && sameOmissions(h.omitted,br.omitted);
  go(s, br);
  if (!belongs) {
    pathOverride = [...h.path];
    pastOmitted = h.omitted || [];
  }
  earlierOpen[bid] = true;
  const targetPath = pathOverride || br.path;
  let newer = 0;
  for (let i = targetPath.length - 1; i >= 0; i--) {
    const seg = s.segments[targetPath[i]];
    if (seg.id === h.id) {
      newer += seg.records.length - 1 - seg.records.indexOf(h.rid);
      break;
    }
    newer += seg.records.length;
  }
  chatPages[bid] = Math.floor(newer / 32);
  tab = 'chat';
  render();
  const node = document.getElementById('rec-' + h.rid);
  if (node) {
    let target = node.querySelector('.bubble');
    if (h.match?.source === '段名') target = node.closest('.segment').querySelector('.segment-line');
    const detail = node.querySelector('.tool-group');
    if (detail && h.match?.tool != null) {
      detail.open = true;
      target = detail.querySelectorAll('.tool-item')[h.match.tool] || node;
    }
    const term = markHit(target, needle);
    node.focus({preventScroll:true});
    (term || target || node).scrollIntoView({block:'center'});
  }
}
function models() {
  const b = bNow();
  openModal(
    '当前分支模型',
    '<p class="hint">下一次请求沿用「' +
      E(b.name) +
      '」的上下文，只切换本分支的模型。</p>' +
      field(
        '连接与模型',
        select(
          'branch-model',
          db.models.map((m) => [m.id, m.provider + ' / ' + m.name]),
          b.model,
        ),
      ) +
      btn('模型连接设置', 'settings', '', 'textact', 'settings') +
      '<details class="small"><summary>原型验证条件</summary>' +
      field(
        '下一次请求',
        select(
          'request-test',
          [
            ['', '正常响应'],
            ['连接失败', '连接失败'],
            ['模型不可用', '模型不可用'],
            ['输入超出模型容量', '输入超出模型容量'],
            ['before', '延迟首个响应'],
            ['tools', '同组读取两个文件'],
            ['self', '压缩本次响应（分步演示）'],
            ['self-omit', '主动省略本次响应（分步演示）'],
          ],
          b.nextFault || '',
        ),
      ) +
      (example === 'tool-results' ? '' :
        '<a class="textact" href="./index.html?example=tool-results" target="_blank" rel="noopener">' +
        I('external') + '打开长日志样例</a>') +
      '</details>',
    btn('取消', 'close') + btn('应用到分支', 'set-model', '', 'btn primary'),
  );
}
function workspaceDialog() {
  openModal(
    '添加工作区',
    field('项目目录', input('new-dir', '', '例如：~/work/new-app', true)) +
      '<small class="hint">使用本地示例目录作为工作区。</small>',
    btn('打开工作区', 'add-workspace', '', 'btn primary', 'folder'),
  );
}

function variantStep(d) {
  if (!review) return;
  variant = 'ABC'[('ABC'.indexOf(variant) + d + 3) % 3];
  const url = new URL(location.href);
  url.searchParams.set('variant', variant);
  collapsed = variant === 'B';
  mobileNav = false;
  relationsOpen = variant === 'C';
  foldedSession = variant === 'C' ? null : foldedSession;
  historyReplace(url);
  render();
}
function historyReplace(url) {
  window.history.replaceState(null, '', url);
}
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  if (el.dataset.act === 'copy-message') {
    copyMessage(el);
    return;
  }
  if (el.dataset.act === 'new-session') {
    openFirstTask(el.dataset.id);
    return;
  }
  serialized(() => handleAction(el));
});
function handleAction(el) {
  const a = el.dataset.act,
    id = el.dataset.id || '',
    s = sNow(),
    b = bNow(),
    w = wNow();
  const lifecycle = ['session-menu', 'rename-session', 'save-session-name', 'archive-session', 'restore-session', 'delete-dialog', 'delete-session'];
  const subject = lifecycle.includes(a) ? getS(id) : null;
  if (lifecycle.includes(a) && !subject) {
    $('#session-actions').hidePopover();
    if (el.closest('#archives-panel')) selectSettingsSection('archives');
    else closeModal();
    notify('这个会话已被删除。');
    render();
    return;
  }
  if (subject?.archived && ['save-session-name', 'rename-session'].includes(a)) {
    closeModal();
    notify('会话已归档，请恢复后再改名。');
    return;
  }
  const fromRowMenu = !!el.closest('#session-actions');
  if (fromRowMenu) {
    $('#session-actions').hidePopover();
    document.querySelector('[data-act="session-menu"][data-id="' + CSS.escape(id) + '"]')?.focus({ preventScroll: true });
  }
  const val = (key) => $('#' + key)?.value.trim() || '';
  const nameRequired = (key) => {
    const f = $('#' + key);
    if (f.value.trim()) return true;
    f.setCustomValidity('请填写此项');
    f.reportValidity();
    f.setCustomValidity('');
    return false;
  };
  if (
    s?.archived &&
    [
      'fork',
      'fork-at',
      'reply-fork',
      'reply-compress',
      'rename-branch',
      'model',
      'pick-item',
      'browse-folder',
      'compress',
      'summary-send',
      'direct',
      'send-draft',
      'stop',
      'replace-response',
      'write-result',
      'drain',
      'resume-branch',
      'continue',
      'confirm-fork',
      'apply-range',
      'reselect-job',
      'apply-direct',
      'read-next',
      'recall-line',
    ].includes(a)
  ) {
    notify('请先取消归档，再继续操作。');
    return;
  }
  switch (a) {
    case 'close':
      closeModal();
      return;
    case 'toggle-nav':
      if (innerWidth <= 720) mobileNav = !mobileNav;
      else collapsed = !collapsed;
      render();
      return;
    case 'session': {
      const next = getS(id);
      if (next) go(next, rememberBranch(next));
      return;
    }
    case 'fold-session':
      foldedSession = foldedSession === sid ? null : sid;
      render();
      $('[data-act="fold-session"]')?.focus({preventScroll:true});
      return;
    case 'relations':
      toggleRelations(!relationsOpen);
      return;
    case 'all-branches':
      toggleRelations(true);
      return;
    case 'close-relations':
      toggleRelations(false);
      return;
    case 'locate-branch':
      locateBranch();
      return;
    case 'tree-branch':
      enterRelatedBranch(id);
      return;
    case 'topology':
      showTopology(s);
      return;
    case 'tree-fold': {
      const state = currentDirectory(s);
      if (state.expanded.has(id)) state.expanded.delete(id);
      else state.expanded.add(id);
      $('#tree-results').innerHTML = branchRows(s, state);
      $('#tree-results [data-act="tree-fold"][data-id="' + CSS.escape(id) + '"]')?.focus({preventScroll:true});
      return;
    }
    case 'tree-origin':
      showOrigin(s, b);
      return;
    case 'origin-context':
      if (inspectedOrigin) showPast(getB(s, inspectedOrigin.branch), inspectedOrigin.path, inspectedOrigin.omitted);
      return;
    case 'branch':
      if (getB(s, id)) go(s, getB(s, id));
      return;
    case 'chat-page':
      chatPages[bid] = (chatPages[bid] || 0) + Number(id);
      scrollEnd = false;
      scrolls[bid + tab] = 0;
      render();
      return;
    case 'earlier': {
      const first = $('.segment')?.dataset.seg;
      chatPages[bid] = 0;
      earlierOpen[bid] = !earlierOpen[bid];
      scrolls[bid + tab] = 0;
      render();
      const box = $('.chat-body');
      const anchor = first && $('.segment[data-seg="' + CSS.escape(first) + '"]');
      if (earlierOpen[bid] && anchor) {
        const offset = anchor.getBoundingClientRect().top - box.getBoundingClientRect().top;
        box.scrollTop = Math.max(0, offset - box.clientHeight * .55);
      }
      if (!box.scrollTop) $('.prior button')?.focus({preventScroll:true});
      return;
    }
    case 'details':
      branchMenu(s, b);
      return;
    case 'tab':
      saveScroll();
      hidePicker();
      tab = id;
      render();
      $('.tab.active').focus({preventScroll:true});
      return;
    case 'fork':
      showFork();
      return;
    case 'reply-fork':
    case 'reply-compress': {
      const segment = el.closest('.segment')?.dataset.seg;
      if (!pathNow().includes(segment) || !s.segments[segment]?.records.includes(id)) {
        notify('这条记录的上下文已变化，请重新选择。');
        refresh();
        return;
      }
      if (a === 'reply-fork') showFork(segment);
      else if (!pathOverride) rangeDialog('compress', segment);
      return;
    }
    case 'fork-at':
      showFork(id);
      return;
    case 'confirm-fork': {
      if (!nameRequired('branch-name')) return;
      const idx = formState.path.indexOf(val('fork-point')),
        prefix = formState.path.slice(0, idx + 1);
      if (b.request && prefix.at(-1) === b.request.sg) {
        const sg = s.segments[prefix.at(-1)];
        prefix[prefix.length - 1] = copyPrefix(s, sg);
      }
      const child = makeBranch(s, val('branch-name'), val('new-model'), {
        branch: b.id,
        path: prefix,
        omitted: formState.omitted,
        point: tailPoint(s, prefix),
      });
      const last = s.segments[prefix.at(-1)]?.records.at(-1);
      if (last && s.records[last].live) {
        child.state = 'wait';
        child.active = last;
      }
      const task = val('first-task');
      if (task) enqueue(s, child, newDraftMessage(task));
      save();
      go(s, child);
      notify('已创建「' + child.name + '」');
      return;
    }
    case 'rename-branch':
      if (!s.archived)
        openModal(
          '重命名分支',
          field('分支名称', input('edit-name', b.name)),
          btn('保存', 'save-branch-name', '', 'btn primary'),
        );
      return;
    case 'save-branch-name':
      if (!nameRequired('edit-name')) return;
      b.name = val('edit-name');
      break;
    case 'versions':
      versions();
      return;
    case 'past': {
      const v = b.versions.find(v => v.id === id);
      showPast(b, v.path, v.omitted);
      return;
    }
    case 'present':
      pathOverride = null;
      closeModal();
      render();
      return;
    case 'segment':
      openModal(
        '整段记录',
        segmentDetails(s, id),
        !s.archived ? btn('从这个段末分叉', 'fork-at', id, 'btn', 'branch') : '',
      );
      return;
    case 'saved-output': {
      const [rid, index] = id.split('/');
      showSavedOutput(s.records[rid], Number(index));
      return;
    }
    case 'read-next':
    case 'recall-line': {
      const [rid, index] = id.split('/');
      const page = s.records[rid]?.tools?.[index]?.page;
      const more = a === 'read-next';
      if (!page || pathOverride || drafts[draftKey()]?.trim() || skills[draftKey()]) return;
      if (!more && !$('#recall-line').reportValidity()) return;
      const line = more ? page.end + 1 : $('#recall-line').valueAsNumber;
      drafts[draftKey()] = '请' + (more ? '续读' : '回查') + '记录 ' + rid + ' 的结果 ' +
        (Number(index)+1) + '，第 ' + line + ' 行' + (more ? '起' : '') + '。';
      tab = 'chat';
      closeModal();
      rememberView();
      render();
      $('#draft').focus();
      return;
    }
    case 'request-view': {
      const v = s.records[id].requestView;
      openModal(
        '本轮模拟请求',
        (v.branch ? prop('发起分支', E(v.branch)) : '') +
        prop('模型', E(v.provider + ' / ' + v.model)) +
          prop('工作目录', E(v.dir)) +
          '<h3>按请求顺序使用的对话记录</h3>' +
          v.items
            .map(
              (x, i) =>
                '<div class="refbox"><b>' +
                (i + 1) +
                ' · ' +
                E(roleName(s, s.records[x])) + responseStatus(s.records[x]) + ' · <code>' + E(x) + '</code>' +
                '</b><p>' +
                markMentions(s.records[x].body, s.records[x].mentions) +
                '</p>' + requestSelections(s.records[x]) +
                (isReplacement(s.records[x]) ? btn('查看来源','source',x,'textact','link') : '') +
                toolsHtml(s.records[x], v.omitted || [], {input:true}) +
                '</div>',
            )
            .join(''),
      );
      return;
    }
    case 'source':
      showSource(id);
      return;
    case 'open-point': {
      const [branch, segment, rid, message, side] = id.split('/');
      const atPoint = s.transfers.find(t => t.record === message)?.[side];
      const location = locationForPoint(s, branch, segment + '/' + rid, atPoint);
      if (!location) return notify('未找到原位置。');
      showHit(location, '');
      return;
    }
    case 'query-origin': {
      const [record, tool] = id.split('/');
      const origin = s.records[record]?.tools?.[tool]?.origin;
      if (!origin) return notify('未找到查询出处。');
      const segment = origin.path?.find(k => s.segments[k]?.records.includes(origin.rid));
      showHit({...origin, id:segment}, '');
      return;
    }
    case 'search-ref':
      searchDialog(s.records[id].refs);
      return;
    case 'open-ref': {
      const f = s.records[id].refs;
      showPast(getB(s, f.branch), f.path, f.omitted);
      return;
    }
    case 'compress':
      rangeDialog('compress');
      return;
    case 'summary-send':
      rangeDialog('summary');
      return;
    case 'apply-range': {
      const p = formState.path,
        selected = rangePath(),
        omit = formState.type === 'compress' && $('input[name="replace"]:checked').value === 'omit',
        j = {
          id: uid('job'),
          type: formState.type,
          path: [...selected],
          ids: selected.slice(p.indexOf(val('range-from')), p.indexOf(val('range-to')) + 1),
          target: val('target'),
          omit,
          omitted: formState.omitted,
          focus: omit ? '' : val('summary-focus'),
          point: tailPoint(s, b.path),
          sentWith: b.omitted || [],
          delay: !omit && $('#slow-summary')?.checked ? 6000 : 0,
          fail: !omit && $('#fail-cap')?.checked,
        };
      if (j.type === 'compress' && selectionIndex(b, j.ids) < 0) {
        notify('选区已失效，请重新选择。');
        closeModal();
        return;
      }
      if (!runJob(s, b, j, formState.tailRecords, formState.reselect)) {
        notify('这项操作已在其他窗口处理。');
        closeModal();
        return;
      }
      notify(j.error || ({
        waiting: j.type === 'compress' ? '已确认，等待本轮响应结束。' : '已确认，等待所选响应结束。',
        queued: '已确认，' + waitingForJob(b,j) + '。',
        generating: '已开始生成摘要。',
        complete: omit ? '已省略所选记录，原文已保留。' : j.type === 'compress' ? '已压缩所选记录，原文已保留。' : '摘要消息已投递。',
      })[j.phase]);
      break;
    }
    case 'reselect-job': {
      const j = b.pending.find(x => x.id === id && x.phase === 'invalid');
      if (j && !pathOverride) rangeDialog('compress', null, j);
      return;
    }
    case 'retry-job':
    case 'cancel-job':
      resolveJob(s, b, b.pending.find(x => x.id === id), a === 'retry-job');
      break;
    case 'direct':
      directDialog();
      return;
    case 'apply-direct':
      if (!nameRequired('direct-text')) return;
      enqueue(
        s,
        getB(s, val('target')),
        newDraftMessage(val('direct-text'), { sender: b.id, sendPoint: tailPoint(s, b.path) }),
      );
      notify('消息已投递到目标分支。');
      break;
    case 'cancel-q': {
      const q = b.queue.find((x) => x.id === id && x.actor === '用户');
      if (q) {
        b.queue = b.queue.filter((x) => x !== q);
        if (!b.queue.length && !b.continuing) b.pending = b.pending.filter(j => !j.automatic);
        s.transfers = s.transfers.filter((t) => t.queue !== q.id);
        notify('已取消排队消息。');
      }
      break;
    }
    case 'send-draft': {
      const body = val('draft');
      if (!body) {
        $('#draft')?.focus();
        return;
      }
      enqueue(s, b, consumeDraft());
      hidePicker();
      rememberView();
      scrollEnd = true;
      break;
    }
    case 'replace-response':
    case 'write-result': {
      const r = s.records[b.active];
      if (!r?.live || r.id !== id || r.initiator !== b.id || !r.selfCompression) return;
      if (a === 'write-result') return finishResponse(s, id);
      if (!r.selfCompression.replaced) replaceResponse(s, b, r);
      break;
    }
    case 'resume-branch':
      if (!canResumeBranch(b)) return;
      delete b.fault;
      b.state = b.active ? 'wait' : 'idle';
      break;
    case 'drain':
      if (!canDrain(b)) return;
      b.queuePaused = false;
      b.resume = false;
      b.state = b.active ? 'wait' : 'idle';
      processQueue(s, b);
      break;
    case 'continue':
      if (!canContinue(b)) return;
      delete b.fault;
      continueBranch(s, b);
      break;
    case 'stop': {
      if (id !== stoppableWork(b)) return;
      const shared = sharedResponse(s,b);
      stopBranch(s, b);
      notify(shared ? (b.active ? '已暂停本分支，共享执行继续。' : '已停止本分支并中止共享执行。') :
        '已停止「' + b.name + '」的工作。');
      break;
    }
    case 'search-page':
      searchState.page += Number(id);
      renderSearchMatches(s);
      $('#matches .entry')?.focus();
      return;
    case 'search':
      searchDialog();
      return;
    case 'hit': {
      const h = searchState.results[Number(id)];
      if (h.locations.length > 1) {
        searchState.focus = h;
        openModal(
          '选择查看记录的上下文',
          h.locations.map((place, i) => btn(locationTitle(s, place), 'hit-branch', i, 'entry', 'history')).join(''),
        );
        return;
      }
      showHit(h);
      return;
    }
    case 'hit-branch': {
      showHit(searchState.focus.locations[Number(id)]);
      return;
    }
    case 'settings':
      settings(id || 'models');
      return;
    case 'settings-section':
      selectSettingsSection(id);
      return;
    case 'project-settings':
      projectSettings(db.workspaces.find(project => project.id === id));
      return;
    case 'model':
      models();
      return;
    case 'set-model':
      b.model = val('branch-model');
      b.nextFault = val('request-test');
      delete b.fault;
      if (b.pending.some(j => j.automatic && j.model !== b.model)) {
        b.pending = b.pending.filter(j => !j.automatic);
        processQueue(s, b);
      }
      notify('本分支模型已更新。');
      break;
    case 'save-project-settings':
      db.workspaces.find(project => project.id === id).model = val('project-default');
      break;
    case 'add-model':
    case 'cancel-model':
      editModelConnection(a === 'add-model');
      return;
    case 'save-connection': {
      if (!['provider', 'endpoint', 'model-title'].every(nameRequired)) return;
      try {
        const u = new URL(val('endpoint'));
        if (!['http:', 'https:'].includes(u.protocol)) throw Error();
      } catch {
        notify('请输入完整的 http 或 https 服务地址。');
        return;
      }
      if (val('auth-mode') === 'env' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(val('env-ref'))) {
        notify('请填写环境变量名。');
        return;
      }
      db.models.push({
        id: uid('m'),
        provider: val('provider'),
        name: val('model-title'),
        endpoint: val('endpoint'),
        env: val('auth-mode') === 'env' ? val('env-ref') : '',
      });
      save();
      refresh();
      settings();
      $('[data-act="add-model"]').focus();
      return;
    }
    case 'browse-folder':
    case 'pick-item':
      if (!el.isConnected) return;
      pickItem(Number(id), a === 'browse-folder');
      return;
    case 'clear-skill':
      delete skills[draftKey()];
      rememberView();
      render();
      $('#draft')?.focus();
      return;
    case 'workspace':
      workspaceDialog();
      return;
    case 'fold-workspace':
      if (foldedProjects.has(id)) foldedProjects.delete(id);
      else foldedProjects.add(id);
      rememberView();
      render();
      document.querySelector('[data-act="fold-workspace"][data-id="' + CSS.escape(id) + '"]')?.focus({ preventScroll:true });
      return;
    case 'pick-workspace':
      openProject(id);
      return;
    case 'add-workspace': {
      if (!nameRequired('new-dir')) return;
      const dir = val('new-dir').replace(/\/+$/, '') || '/';
      let nw = db.workspaces.find((x) => x.dir === dir);
      if (!nw) {
        nw = {
          id: uid('w'),
          name: dir.split('/').filter(Boolean).at(-1) || dir,
          dir,
          model: '',
          skills: [],
          rules: '',
        };
        db.workspaces.push(nw);
      }
      save();
      openProject(nw.id);
      return;
    }
    case 'start-task': {
      if (sid || id !== wb) return;
      const body = val('draft');
      if (!body) return;
      const session = makeSession(demoSessionTitle(body), wb);
      const branch = makeBranch(session, '起始分支', firstTaskModel());
      db.sessions.unshift(session);
      enqueue(session, branch, consumeDraft());
      delete startModels[wb];
      sessionQuery = '';
      go(session, branch);
      $('#draft')?.focus({preventScroll:true});
      return;
    }
    case 'session-menu':
      showSessionMenu(subject, el);
      return;
    case 'rename-session':
      openModal(
        '重命名「' + subject.name + '」',
        field('会话名称', input('edit-name', subject.name)),
        btn('保存', 'save-session-name', id, 'btn primary'),
      );
      return;
    case 'save-session-name':
      if (!nameRequired('edit-name')) return;
      subject.name = val('edit-name');
      break;
    case 'archive-session':
      subject.archived = true;
      stopSession(subject);
      notify('已归档，可在设置中查看。');
      if (id === sid) {
        save();
        openProject(subject.workspace);
        return;
      }
      break;
    case 'restore-session': {
      subject.archived = false;
      save();
      refresh();
      updateArchiveList();
      ($('#archive-results .archive-open') || $('.settings-nav [aria-pressed="true"]')).focus();
      notify('已恢复至「' + db.workspaces.find(project => project.id === subject.workspace).name + '」。');
      return;
    }
    case 'delete-dialog': {
      const warning = '<p>将先停止「' + E(subject.name) + '」中正在执行的工作，再删除该会话的 ' +
        subject.branches.length + ' 条分支、消息队列和历史记录。</p>' +
        '<p class="hint">此操作不可撤销。工作区目录中的文件仍然保留。</p>';
      const fromArchive = !!el.closest('#archives-panel');
      const buttons = btn('取消', fromArchive ? 'cancel-archive-delete' : 'close', id) +
        btn('确认删除会话', 'delete-session', id, 'btn danger');
      if (fromArchive) {
        $('#archive-index').hidden = true;
        const confirm = $('#archive-confirm');
        confirm.innerHTML = '<h3>删除整个会话？</h3><div class="stack">' + warning +
          '<div class="settings-buttons">' + buttons + '</div></div>';
        confirm.hidden = false;
        confirm.querySelector('button').focus();
      } else openModal('删除整个会话？', warning, buttons);
      return;
    }
    case 'cancel-archive-delete':
      selectSettingsSection('archives');
      $('#archive-results [data-act="delete-dialog"][data-id="' + CSS.escape(id) + '"]')?.focus();
      return;
    case 'delete-session': {
      const fromArchive = !!el.closest('#archive-confirm');
      if (fromArchive && !subject.archived) {
        selectSettingsSection('archives');
        notify('此会话已经恢复。');
        return;
      }
      stopSession(subject);
      db.sessions = db.sessions.filter((x) => x !== subject);
      delete lastBranches[id];
      if (lastSessions[subject.workspace] === id) delete lastSessions[subject.workspace];
      if (id === sid) {
        const n = db.sessions.find(x => x.workspace === wb && !x.archived);
        sid = n?.id || null;
        bid = n ? rememberBranch(n).id : null;
        pathOverride = null;
        tab = 'chat';
        rememberView();
      }
      if (fromArchive) {
        save();
        refresh();
        selectSettingsSection('archives');
        notify('会话已删除。');
        return;
      }
      break;
    }
    case 'prev-variant':
      variantStep(-1);
      return;
    case 'next-variant':
      variantStep(1);
      return;
    default:
      return;
  }
  save();
  closeModal();
  render();
  if (subject) {
    const project = document.querySelector('.project-group[data-project="' + CSS.escape(subject.workspace) + '"]');
    const row = project?.querySelector('[data-act="session-menu"][data-id="' + CSS.escape(id) + '"]');
    const fallback = project?.querySelector('.project-name');
    (row?.checkVisibility() ? row : fallback)?.focus({ preventScroll: true });
  }
  if (a === 'send-draft') $('#draft')?.focus({ preventScroll: true });
}
// Reflow text without remounting the editor or losing its selection and open tool details.
let readingAnchor;
window.addEventListener('trees-before-appearance', () => {
  const box = $('.chat-body');
  if (!box || tab!=='chat') return;
  const bottom = box.scrollHeight-box.scrollTop-box.clientHeight < 3;
  const top = box.getBoundingClientRect().top;
  const row = !bottom && Array.from(box.querySelectorAll('.message')).find(m => m.getBoundingClientRect().bottom>top);
  readingAnchor = {box, bottom, row, y:row && row.getBoundingClientRect().top};
});
window.addEventListener('trees-appearance', () => {
  const draft = $('#draft');
  if (draft) {
    const scroll = draft.scrollTop;
    sizeDraft();
    draft.scrollTop = scroll;
    syncDraftMarks(draft);
  }
  if (!readingAnchor) return;
  const {box,bottom,row,y} = readingAnchor;
  if (bottom) box.scrollTop = box.scrollHeight;
  else if (row) box.scrollTop += row.getBoundingClientRect().top-y;
  readingAnchor = null;
});
window.addEventListener('storage', (e) => {
  if (e.key !== STORE || !syncDemo()) return;
  if (sid && !bNow()) {
    sid = db.sessions.find((x) => x.workspace === wb && !x.archived)?.id;
    bid = sNow()?.branches[0]?.id;
    pathOverride = null;
    closeModal();
  }
  adoptTimers();
  refresh();
  if ($('#modal').open && $('#archive-index') && !$('#archives-panel').hidden && !$('#archive-index').hidden) updateArchiveList();
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'archive-filter') updateArchiveList();
  if (e.target.id === 'tree-query') filterDirectory();
  if (e.target.id === 'draft') {
    trackDraft(e.target);
    sizeDraft();
    if (e.isComposing) hidePicker();
    else updatePicker(e.target);
    rememberView();
  }
  if (e.target.id === 'query') searchResults();
  if (e.target.id === 'session-filter') {
    sessionQuery = e.target.value;
    $('#session-results').innerHTML = sessionRows();
  }
});
document.addEventListener('scroll', (e) => {
  if (e.target.id === 'draft') $('#draft-marks').scrollTop = e.target.scrollTop;
  if (e.target.matches?.('.main')) positionPicker();
  if (e.target.matches?.('.navscroll') && $('#session-actions').matches(':popover-open')) $('#session-actions').hidePopover();
}, true);
window.addEventListener('resize', () => { $('#session-actions').hidePopover(); sizeDraft(); placeBranchMenu(); });
function dismissOutsideComposer(e) {
  if (picker && !e.target.closest('#composer-list, #draft')) hidePicker();
}
document.addEventListener('pointerdown', dismissOutsideComposer);
document.addEventListener('focusin', dismissOutsideComposer);
document.addEventListener('focusin', e => {
  if (!e.target.matches('#matches .entry')) return;
  $('#matches .is-current')?.classList.remove('is-current');
  e.target.classList.add('is-current');
});
document.addEventListener('mousedown', e => {
  if (e.target.closest('#composer-list')) e.preventDefault();
});
document.addEventListener('pointermove', e => {
  const item = e.target.closest('#composer-list [role="option"]:enabled');
  if (picker && item && picker.index !== Number(item.dataset.id)) highlightOption(Number(item.dataset.id),false);
});
document.addEventListener('selectionchange', () => {
  const el = $('#draft');
  if (picker && el === document.activeElement && (el.selectionStart !== picker.end || el.selectionEnd !== picker.end)) updatePicker(el);
});
document.addEventListener('compositionend', e => {
  if (e.target.id === 'draft') updatePicker(e.target);
});
$('#session-actions').addEventListener('toggle', (e) => {
  if (e.newState === 'closed') document.querySelectorAll('.menu-open').forEach((row) => row.classList.remove('menu-open'));
});
document.addEventListener('change', (e) => {
  const id = e.target.id;
  if (id === 'global-default') {
    const value = e.target.value;
    serialized(() => {
      db.defaultModel = value;
      save();
      refresh();
    });
  }
  if (id === 'start-model') {
    startModels[wb] = e.target.value;
    rememberView();
  }
  if (id === 'tree-status') filterDirectory();
  if (id === 'fork-point') updateForkPreview();
  if (e.target.name === 'replace' || id === 'range-from' || id === 'range-to' || (id === 'target' && $('#range-preview'))) rangePreview();
  if (id === 'include-refs') searchState.includeRefs = e.target.checked;
  if (['scope', 'include-refs', 'find-from', 'find-to'].includes(id)) searchResults();
  if (id === 'auth-mode') $('#env-ref').disabled = e.target.value === 'none';
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229 || pickerKeys(e) || searchKeys(e) || relationKeys(e)) return;
  const menu = $('#modal.branch-actions[open] .menu-list') || $('#session-actions');
  if (menu.matches('.menu-list') || menu.matches(':popover-open')) {
    const items = Array.from(menu.querySelectorAll('button,a'));
    if (e.key === 'Escape') {
      if (menu.matches('.menu-list')) return;
      e.preventDefault();
      menu.hidePopover();
      document.querySelector('[data-act="session-menu"][data-id="' + CSS.escape(menu.dataset.session) + '"]')?.focus();
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const i = items.indexOf(document.activeElement);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    } else if (e.key === 'Tab' && menu.id === 'session-actions') menu.hidePopover();
    return;
  }
  if (e.key === 'Escape' && mobileNav && !$('#modal').open) {
    mobileNav = false;
    render();
    document.querySelector('.topbar [data-act="toggle-nav"]')?.focus();
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'draft') {
    e.preventDefault();
    if (!e.repeat) $('.composer .sendbtn')?.click();
  }
  if (!$('#modal').open && !$('.shell').inert && sNow() && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    searchDialog();
  }
  if (
    !$('#modal').open &&
    review &&
    !e.target.closest('input,textarea,select,[contenteditable=true]') &&
    ['ArrowLeft', 'ArrowRight'].includes(e.key)
  ) {
    e.preventDefault();
    variantStep(e.key === 'ArrowLeft' ? -1 : 1);
  }
});
$('#modal').addEventListener('cancel', e => {
  const cancel = $('#archive-confirm:not([hidden]) [data-act="cancel-archive-delete"]');
  if (cancel && !$('#archives-panel').hidden) {
    e.preventDefault();
    cancel.click();
  }
});
$('#modal').addEventListener('close', () => {
  // The native close event is asynchronous. Never steal focus from a new task or a search hit.
  if ($('#modal').open || document.activeElement !== document.body) return;
  if (lastModalTrigger?.isConnected) lastModalTrigger.focus({ preventScroll: true });
  else if (lastModalTrigger?.matches('.navbase [data-act="settings"], .project-config, .branch-menu-trigger, .record-search')) {
    const {act,id} = lastModalTrigger.dataset;
    const trigger = $('#app [data-act="' + CSS.escape(act) + '"]' + (id ? '[data-id="' + CSS.escape(id) + '"]' : ''));
    if (!trigger?.closest('[inert]')) trigger?.focus({preventScroll:true});
  }
});
$('#modal').addEventListener('click', (e) => {
  if (e.target === $('#modal')) {
    const rect = e.target.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
      closeModal();
  }
});
compactRelations.addEventListener('change', () => { if (relationsOpen) refresh(); });
matchMedia('(max-width:720px)').addEventListener('change', () => {
  mobileNav = false;
  render();
});
render();
save();
if (deepLink.get('view') === 'appearance') settings('appearance');
