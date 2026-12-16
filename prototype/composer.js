'use strict';

// The offline workspaces use sample paths, just as the tool history does.
function workspacePaths(w) {
  const paths = ['README.md', 'docs/README.md'];
  if (w.rules) paths.push(w.rules);
  if (w.dir === '~/work/atlas-web') paths.push('src/api/list.ts', 'src/views/ItemList.tsx', 'tests/list-retry.spec.ts');
  if (w.dir === '~/work/atlas-api') paths.push('src/api/list.ts');
  return paths;
}

function commandOptions() {
  const session = sNow();
  if (!session || session.archived) return [];
  const empty = !bNow().path.length;
  const solo = session.branches.length < 2;
  return [
    { name:'压缩', alias:'compact', icon:'compress', detail:'选取连续整段，生成摘要或主动省略', disabled:empty && '当前上下文为空' },
    { name:'分叉', alias:'fork', icon:'branch', detail:'从当前末尾或较早的段末分出', disabled:empty && '当前上下文为空' },
    { name:'新建分支', alias:'branch', icon:'plus', detail:'从空上下文开始' },
    { name:'分支发消息', alias:'send', icon:'send', detail:'直接发给本会话的另一条分支', disabled:solo && '需要另一条分支' },
  ].map(item => ({...item, group:'命令', kind:'command'}));
}

function slashOptions(query) {
  const items = availableSkills(wNow()).map(skill => ({
    ...skill, kind:'skill', icon:'skill', group:'技能', detail:skill.source + '技能',
  }));
  return [...commandOptions(), ...items].filter(item => matchesQuery(query, item.name, item.alias));
}

function matchesQuery(query, ...fields) {
  return fields.some(field => field?.toLocaleLowerCase().includes(query));
}

function mentionOptions(query) {
  const paths = workspacePaths(wNow());
  const folder = query.slice(0, query.lastIndexOf('/') + 1);
  const filter = query.slice(folder.length);
  const items = [];
  const dirs = new Set();
  if (folder && !filter && paths.some(path => path.toLowerCase().startsWith(folder))) {
    const parent = folder.slice(0, -1).lastIndexOf('/') + 1;
    items.push({kind:'browse', name:'返回上一级', path:folder.slice(0, parent), group:'目录 · ' + folder, icon:'up'});
  }
  for (const path of paths) {
    if (!path.toLowerCase().startsWith(folder)) continue;
    const parts = path.slice(folder.length).split('/');
    let prefix = path.slice(0, folder.length);
    for (const part of parts.slice(0, -1)) {
      prefix += part + '/';
      dirs.add(prefix);
    }
  }
  for (const path of [...dirs, ...paths]) {
    if (!path.toLowerCase().startsWith(folder)) continue;
    const relative = path.slice(folder.length);
    const isDirectory = path.endsWith('/');
    const name = relative.replace(/\/$/, '');
    if (filter ? !matchesQuery(filter, relative) : name.includes('/')) continue;
    items.push({kind:isDirectory ? 'folder' : 'file', name:relative, path, icon:isDirectory ? 'folder' : 'file',
      group:folder ? '目录 · ' + folder : '目录与文件'});
  }
  if (!folder && sNow()) {
    const branches = sNow().branches;
    const names = new Set(), duplicates = new Set();
    for (const branch of branches) {
      if (names.has(branch.name)) duplicates.add(branch.name);
      names.add(branch.name);
    }
    for (const branch of branches) {
      if (!matchesQuery(query, branch.name)) continue;
      const caption = branch.id === bid ? '当前分支' : statusNames[branch.state];
      items.push({kind:'branch', group:'分支', name:branch.name, id:branch.id, icon:'branch',
        detail:duplicates.has(branch.name) ? branch.id.slice(-6) + ' · ' + caption : caption});
    }
  }
  return items;
}

// Offsets identify explicit selections. Plain text that happens to match a name stays plain text.
function trackDraft(el) {
  const key = draftKey();
  const before = drafts[key] || '';
  const after = el.value;
  const delta = after.length - before.length;
  if (draftMentions[key]?.length && before !== after) {
    let left = 0, right = before.length;
    while (left < before.length && left < after.length && before[left] === after[left]) left++;
    while (right > left && right + delta > left && before[right - 1] === after[right + delta - 1]) right--;
    draftMentions[key] = draftMentions[key].filter(item => {
      if (item.start + item.text.length <= left) return true;
      if (item.start < right) return false;
      item.start += delta;
      return true;
    });
  }
  drafts[key] = after;
}

function updateBranchNames(key) {
  if (!sNow()) return;
  let offset = 0;
  for (const item of draftMentions[key] || []) {
    item.start += offset;
    if (item.kind !== 'branch') continue;
    const branch = getB(sNow(), item.id);
    if (!branch || item.text === '@' + branch.name) continue;
    const text = '@' + branch.name;
    const body = drafts[key];
    drafts[key] = body.slice(0, item.start) + text + body.slice(item.start + item.text.length);
    offset += text.length - item.text.length;
    item.text = text;
  }
}

function markMentions(body, mentions) {
  if (!mentions?.length) return E(body);
  let result = '', cursor = 0;
  for (const item of mentions) {
    if (!body.startsWith(item.text, item.start)) continue;
    result += E(body.slice(cursor, item.start)) + '<mark>' + E(item.text) + '</mark>';
    cursor = item.start + item.text.length;
  }
  return result + E(body.slice(cursor));
}

function requestSelections(record) {
  const selected = (record.mentions || []).map(item => {
    if (item.kind === 'branch') return '分支 · ' + item.text.slice(1) + ' · ' + item.id;
    return (item.kind === 'folder' ? '目录 · ' : '文件 · ') + item.path;
  });
  if (record.skill) selected.unshift('技能 · ' + record.skill);
  return selected.map(label => '<div class="request-selection">' + E(label) + '</div>').join('');
}

function syncDraftMarks(el) {
  const marks = $('#draft-marks');
  const selections = draftMentions[draftKey()];
  if (!selections?.length) {
    marks.replaceChildren();
    return;
  }
  marks.innerHTML = markMentions(el.value, selections) + '\n';
  marks.style.width = el.clientWidth + 'px';
  marks.scrollTop = el.scrollTop;
}

function consumeDraft() {
  const key = draftKey();
  const body = $('#draft').value;
  const leading = body.length - body.trimStart().length;
  const mentions = draftMentions[key]?.map(item => ({...item, start:item.start - leading}));
  const message = newDraftMessage(body.trim(), {skill:skills[key] || '', mentions});
  delete drafts[key];
  delete draftMentions[key];
  delete skills[key];
  return message;
}

let picker = null;
function hidePicker() {
  picker = null;
  const list = $('#composer-list');
  if (list) {
    list.hidden = true;
    list.replaceChildren();
  }
  $('#draft')?.removeAttribute('aria-activedescendant');
}

function pickerRows(options) {
  let group = '';
  return options.map((item, index) => {
    const heading = item.group === group ? '' : '<div class="picker-heading" role="presentation">' + E(item.group) + '</div>';
    group = item.group;
    const detail = item.disabled || item.detail;
    const browse = item.kind === 'folder' ?
      '<button type="button" class="browse-folder" tabindex="-1" data-act="browse-folder" data-id="' + index +
      '" aria-label="进入 ' + E(item.path) + '" title="进入目录 (→)">' + I('chev') + '</button>' : '';
    return heading + '<div class="picker-row" role="presentation"><button type="button" role="option" tabindex="-1" ' +
      'id="suggestion-' + index + '" data-act="pick-item" data-id="' + index + '" aria-selected="false" ' +
      'title="' + E(item.path || item.name) + '"' + (item.disabled ? ' disabled aria-disabled="true"' : '') + '>' +
      I(item.icon) + '<span class="picker-name">' + E(item.name) + '</span>' +
      (item.alias ? '<small class="command-alias">' + E(item.alias) + '</small>' : '') +
      (detail ? '<small class="picker-detail">' + E(detail) + '</small>' : '') + '</button>' + browse + '</div>';
  }).join('') || '<div class="picker-empty" role="status">没有匹配项</div>';
}

function positionPicker() {
  if (!picker) return;
  const list = $('#composer-list');
  const top = list.closest('.composer').getBoundingClientRect().top;
  const limit = $('.main').getBoundingClientRect().top;
  list.style.maxHeight = Math.min(450, Math.max(70, top - limit - 14)) + 'px';
}

function highlightOption(index, scroll = true) {
  const list = $('#composer-list');
  list.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected','false');
  picker.index = index;
  const option = $('#suggestion-' + index);
  if (!option) {
    $('#draft').removeAttribute('aria-activedescendant');
    return;
  }
  option.setAttribute('aria-selected','true');
  $('#draft').setAttribute('aria-activedescendant', option.id);
  if (!scroll) return;
  const row = option.parentElement;
  if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 30;
  if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
    list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + 5;
}

function updatePicker(el, previous = picker) {
  const end = el.selectionStart;
  const match = /(?:^|[\s，。！？、；：（【“‘(,;:!?]|\p{Script=Han})(?:\/([^\s/@]*)|@([^\s@]*))$/u.exec(el.value.slice(0,end));
  if (!match || el.selectionEnd !== end) return hidePicker();
  const isSlash = match[1] !== undefined;
  const raw = isSlash ? match[1] : match[2];
  const start = end - raw.length - 1;
  if (draftMentions[draftKey()]?.some(item => start >= item.start && start < item.start + item.text.length)) return hidePicker();
  const query = raw.toLocaleLowerCase();
  const options = isSlash ? slashOptions(query) : mentionOptions(query);
  const sameQuery = previous?.start === start && previous.query === query && previous.isSlash === isSlash;
  const previousItem = sameQuery && previous.options[previous.index];
  const index = previousItem && options[previous.index]?.name === previousItem.name && !options[previous.index].disabled
    ? previous.index
    : options.findIndex(item => !item.disabled && item.kind !== 'browse');
  picker = {start, end, query, isSlash, options, index, key:draftKey()};
  const list = $('#composer-list');
  list.setAttribute('aria-label',isSlash ? '命令与技能' : '目录、文件与分支');
  list.innerHTML = pickerRows(options);
  list.hidden = false;
  list.scrollTop = 0;
  positionPicker();
  highlightOption(index);
}

function editDraft(el, start, end, text) {
  el.setRangeText(text, start, end, 'end');
  trackDraft(el);
  hidePicker();
  sizeDraft();
  el.focus({preventScroll:true});
  rememberView();
}

function pickItem(index, browse = false) {
  const el = $('#draft');
  const item = picker?.options[index];
  if (!el || !item || item.disabled || picker.key !== draftKey()) return;
  const {start,end} = picker;
  if (item.kind === 'browse' || browse) {
    editDraft(el, start, end, '@' + item.path);
    updatePicker(el);
    return;
  }
  if (item.kind === 'command') {
    editDraft(el, start, end, '');
    switch (item.alias) {
      case 'compact': return rangeDialog('compress');
      case 'fork': return showFork();
      case 'branch': return showFork('empty', []);
      case 'send': return directDialog();
    }
  }
  const key = draftKey();
  if (item.kind === 'skill') {
    skills[key] = item.name;
    editDraft(el, start, end, '');
    render();
    $('#draft').focus({preventScroll:true});
    $('#draft').setSelectionRange(start,start);
    return;
  }
  const text = '@' + (item.path || item.name);
  const space = end === el.value.length ? ' ' : '';
  editDraft(el, start, end, text + space);
  const selections = draftMentions[key] ||= [];
  selections.push({kind:item.kind, id:item.id, path:item.path, start, text});
  selections.sort((a,b) => a.start - b.start);
  syncDraftMarks(el);
  rememberView();
}

function pickerKeys(e) {
  if (e.target.id !== 'draft') return false;
  const el = e.target;
  if ((e.key === 'Backspace' || e.key === 'Delete') && el.selectionStart === el.selectionEnd) {
    const caret = el.selectionStart;
    const item = draftMentions[draftKey()]?.find(m =>
      e.key === 'Backspace' ? caret === m.start + m.text.length : caret === m.start);
    if (item) {
      e.preventDefault();
      editDraft(el, item.start, item.start + item.text.length, '');
      return true;
    }
  }
  if (!picker) return false;
  if (e.key === 'Escape') { e.preventDefault(); hidePicker(); return true; }
  const {options,index} = picker;
  if (e.key === 'ArrowRight' && options[index]?.kind === 'folder') {
    e.preventDefault();
    pickItem(index, true);
    return true;
  }
  if (e.key === 'ArrowLeft' && options[0]?.kind === 'browse') {
    e.preventDefault();
    pickItem(0);
    return true;
  }
  if (['ArrowDown','ArrowUp'].includes(e.key) && index >= 0) {
    e.preventDefault();
    let next = index;
    do {
      next = (next + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    } while (options[next].disabled);
    highlightOption(next);
    return true;
  }
  if (!e.shiftKey && (e.key === 'Enter' || (e.key === 'Tab' && index >= 0))) {
    e.preventDefault();
    if (index >= 0) pickItem(index);
    return true;
  }
  return false;
}
