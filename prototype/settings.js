'use strict';

function modelConnections() {
  return db.models.map(m => '<li class="connection-row"><div class="connection-name"><b>' + E(m.name) +
    '</b><span>' + E(m.provider) + '</span></div><code>' + E(m.endpoint) + '</code><small>' +
    E(m.env ? '凭据引用 · ' + m.env : '本地免认证') + '</small></li>').join('');
}

function modelSettingsPanel() {
  return '<div id="model-overview"><h3 id="models-title">模型</h3>' +
    field('全局默认模型', select('global-default', db.models.map(m => [m.id, m.name]), db.defaultModel)) +
    '<p class="hint">新会话优先使用项目默认模型，项目未指定时使用此模型。</p>' +
    '<div class="settings-subhead"><h4>模型连接</h4>' + btn('添加连接', 'add-model', '', 'btn', 'plus') + '</div>' +
    '<ul class="settings-list">' + modelConnections() + '</ul></div>' +
    '<div id="connection-editor" hidden><h3>添加模型连接</h3><div class="stack">' +
    field('连接名称', input('provider', '', '例如：本地连接')) +
    field('服务地址', input('endpoint', '', '例如：http://localhost:11434/v1')) +
    field('认证方式', select('auth-mode', [['env', '环境变量引用'], ['none', '本地免认证']], 'env')) +
    field('环境变量名', input('env-ref', '', '例如：MODEL_API_KEY')) +
    field('模型 ID', input('model-title', '', '例如：local-model')) +
    '<small class="hint">演示配置只保存凭据引用，请勿输入真实密钥。</small><div class="settings-buttons">' +
    btn('取消', 'cancel-model') + btn('保存连接', 'save-connection', '', 'btn primary') + '</div></div></div>';
}

function archiveSettingsPanel() {
  return '<div id="archive-index"><h3 id="archives-title">已归档会话</h3>' +
    '<label class="archive-search">' + I('search') +
    '<input type="search" id="archive-filter" placeholder="查找会话或工作区" aria-label="查找已归档会话或工作区"></label>' +
    '<div id="archive-results"></div></div><div id="archive-confirm" hidden></div>';
}

function updateArchiveList() {
  const field = $('#archive-filter');
  const archived = db.sessions.filter(s => s.archived);
  if (!archived.length) field.value = '';
  field.closest('label').hidden = !archived.length;
  const query = field.value.trim().toLocaleLowerCase();
  const rows = archived.map(s => {
    const w = db.workspaces.find(w => w.id === s.workspace);
    if (![s.name, w.name, w.dir].some(text => text.toLocaleLowerCase().includes(query))) return '';
    const location = db.workspaces.some(other => other.id !== w.id && other.name === w.name) ? w.dir : w.name;
    return '<li class="archived-row"><button class="archive-open" data-act="session" data-id="' + E(s.id) +
      '" title="' + E('查看「' + s.name + '」的历史') + '"><b>' + E(s.name) + '</b><small title="' + E(w.dir) + '">' +
      I('folder') + E(location) + '</small></button><div class="archive-actions">' +
      btn('恢复', 'restore-session', s.id, 'btn') + ib('删除「' + s.name + '」', 'delete-dialog', 'trash', s.id) +
      '</div></li>';
  }).join('');
  $('#archive-results').innerHTML = rows ? '<ul class="settings-list">' + rows + '</ul>' :
    empty(archived.length ? 'search' : 'archive', archived.length ? '没有匹配的已归档会话' : '暂无已归档会话');
}

function selectSettingsSection(name, focus = true) {
  const archives = name === 'archives';
  for (const pane of document.querySelectorAll('.settings-pane')) pane.hidden = pane.id !== name + '-panel';
  const appearance = $('#appearance-panel');
  if (name === 'appearance' && !appearance.hasAttribute('data-appearance')) TreesAppearance.mount(appearance);
  const nav = $('.settings-nav');
  for (const item of nav.querySelectorAll('button')) {
    item.setAttribute('aria-pressed', String(item.dataset.id === name));
  }
  if (archives) {
    $('#archive-index').hidden = false;
    $('#archive-confirm').hidden = true;
    updateArchiveList();
  }
  if (focus) nav.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
}

function settings(name = 'models') {
  const categories = [['appearance', '外观', 'palette'], ['models', '模型', 'model'], ['archives', '已归档会话', 'archive']];
  const rail = '<nav class="settings-nav" aria-label="设置类别">' + categories.map(([id, label, icon]) =>
    btn(label, 'settings-section', id, 'settings-category', icon)).join('') + '</nav>';
  openModal('Trees Agent 设置', rail +
    '<section id="appearance-panel" class="settings-pane" aria-label="外观" hidden></section>' +
    '<section id="models-panel" class="settings-pane" aria-label="模型">' + modelSettingsPanel() + '</section>' +
    '<section id="archives-panel" class="settings-pane" aria-label="已归档会话" hidden>' + archiveSettingsPanel() +
    '</section>', '', 'agent-settings');
  selectSettingsSection(name);
}

function editModelConnection(editing) {
  const editor = $('#connection-editor');
  $('#model-overview').hidden = editing;
  editor.hidden = !editing;
  if (!editing) {
    editor.querySelectorAll('input').forEach(el => { el.value = ''; });
    $('#auth-mode').selectedIndex = 0;
    $('#env-ref').disabled = false;
  }
  (editing ? $('#provider') : $('[data-act="add-model"]')).focus();
}

function projectSettings(w) {
  const skills = availableSkills(w).map(x => '<div class="entry"><b>' + E(x.name) + '</b><small>' +
    E(x.path) + ' · ' + x.source + '</small></div>').join('');
  openModal('项目配置 · ' + w.name,
    field('项目默认模型', select('project-default', [['', '沿用全局默认'], ...db.models.map(m => [m.id, m.name])], w.model)) +
    prop('工作目录', '<code>' + E(w.dir) + '</code>') +
    prop('全局指令', '<code>~/.trees/AGENTS.md</code>') +
    prop('项目指令', '<code>' + E(w.rules ? w.dir + '/' + w.rules : '无项目指令') + '</code>') +
    '<details class="project-skills"><summary>查看技能来源</summary><div class="stack">' + skills + '</div></details>',
    btn('保存', 'save-project-settings', w.id, 'btn primary'));
}
