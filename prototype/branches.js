'use strict';

const branchPageSize = 24;
function pageSlice(items, state, key) {
  const pages = Math.max(1, Math.ceil(items.length / branchPageSize));
  const page = (state[key] = Math.max(0, Math.min(state[key], pages - 1)));
  return { items: items.slice(page * branchPageSize, (page + 1) * branchPageSize), page, pages };
}
function pager(part, action) {
  if (part.pages === 1) return '';
  const control = (delta, text, disabled) =>
    '<button class="page-btn" data-act="' +
    action +
    '" data-id="' +
    delta +
    '" ' +
    (disabled ? 'disabled' : '') +
    '>' +
    text +
    '</button>';
  return (
    '<nav class="branch-pager" aria-label="分页">' +
    control(-1, '上一页', part.page === 0) +
    '<span>' +
    (part.page + 1) +
    ' / ' +
    part.pages +
    '</span>' +
    control(1, '下一页', part.page + 1 === part.pages) +
    '</nav>'
  );
}
function filterControls(state, prefix) {
  return (
    '<div class="branch-filters"><label class="branch-find">' +
    I('search') +
    '<input type="search" id="' +
    prefix +
    '-query" value="' +
    E(state.query) +
    '" placeholder="查找分支" aria-label="按名称查找分支"></label>' +
    '<select id="' +
    prefix +
    '-status" aria-label="按运行状态筛选">' +
    option('', '全部状态', state.status) +
    Object.entries(statusNames)
      .map(([v, n]) => option(v, n, state.status))
      .join('') +
    '</select></div>'
  );
}
function matchesBranch(br, state) {
  return (
    (!state.status || br.state === state.status) &&
    br.name.toLocaleLowerCase().includes(state.query.trim().toLocaleLowerCase())
  );
}
// Drawing a branch from Ω does not make the branch that initiated it its parent.
// Keep origin.branch for the separate provenance view.
const SESSION_ROOT = 'Ω';
function branchParentId(branch) {
  const source = branch?.origin;
  return source && source.point !== SESSION_ROOT ? source.branch : SESSION_ROOT;
}
function groupedBranches(s) {
  const children = new Map();
  for (const branch of s.branches) {
    const parent = branchParentId(branch);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(branch);
  }
  return children;
}
// The left rail is a shortcut list. Hierarchy and filtering live in the session panel.
let directory = null;
let inspectedOrigin = null;
let foldedSession = null;
let relationsOpen = false;
const compactRelations = matchMedia('(max-width:1119px)');

function currentDirectory(s) {
  if (directory?.session !== s.id) {
    const initial = s.branches.length <= 12 ? s.branches : s.branches.filter(b => branchParentId(b) === SESSION_ROOT);
    directory = {session:s.id, branch:null, expanded:new Set(initial.map(b => b.id)), query:'', status:''};
  }
  if (directory.branch !== bid) {
    directory.branch = bid;
    directory.query = directory.status = '';
    revealParents(s, directory);
  }
  return directory;
}
function revealParents(s, state) {
  const byId = new Map(s.branches.map(br => [br.id,br]));
  for (let parent = branchParentId(bNow()); parent !== SESSION_ROOT; parent = branchParentId(byId.get(parent)))
    state.expanded.add(parent);
}
function branchStatus(br, compact = false) {
  const label = statusNames[br.state];
  return '<span class="branch-status ' + br.state + (br.state === 'idle' && compact ? ' sr-only' : '') +
    '" title="' + E(label) + '">' + (compact && br.state === 'wait' ? '等待中' : E(label)) + '</span>';
}
function branchDirectory(s) {
  const preview = s.branches.slice(0, 5);
  if (!preview.some(br => br.id === bid)) preview[preview.length - 1] = bNow();
  return '<div class="session-branches" aria-label="' + E(s.name) + '的分支">' + preview.map(br =>
    '<div class="branch-row' + (br.id === bid ? ' is-active' : '') + '">' +
    '<button class="branch-link" data-act="branch" data-id="' + E(br.id) +
      '" title="' + E(br.name + ' · ' + statusNames[br.state]) + '" aria-current="' + (br.id === bid ? 'page' : 'false') + '">' +
      I('branch') + '<span class="branch-name"><span>' + E(br.name) + '</span></span>' +
      branchStatus(br,true) + '</button></div>').join('') +
      (s.branches.length > preview.length ?
        '<button class="all-branches" data-act="all-branches">查看全部 ' + s.branches.length + ' 条分支' + I('arrow') + '</button>' : '') +
    '</div>';
}
function relationsToggle(s) {
  if (s.branches.length < 2) return '';
  return '<button class="relations-toggle" data-act="relations" title="分支关系" aria-label="分支关系" ' +
    'aria-expanded="' + relationsOpen + '" aria-controls="relations">' + I('rightPanel') + '<span>分支关系</span></button>';
}
function relationsPanel(s) {
  const state = currentDirectory(s);
  return '<button class="relations-shade" aria-label="收起分支关系" data-act="close-relations"></button>' +
    '<aside id="relations" aria-label="分支关系">' +
    '<header class="relations-head"><h2>分支关系</h2><span>' + s.branches.length + '</span>' +
    btn('拓扑图','topology','','topology-trigger','graph') + ib('关闭分支关系','close-relations','close') + '</header>' +
    filterControls(state, 'tree') +
    '<div class="tree-tools"><span id="tree-total" role="status"></span>' +
    btn('定位当前','locate-branch','','textact','locate') + '</div>' +
    '<div id="tree-results">' + branchRows(s,state) + '</div></aside>';
}
function branchRows(s, state) {
  const groups = groupedBranches(s);
  const byId = new Map(s.branches.map(br => [br.id,br]));
  const filtered = state.query.trim() || state.status;
  const rows = [];
  function visit(siblings, rails) {
    siblings.forEach((br, i) => {
      const last = i === siblings.length - 1;
      rows.push({br, rails, last});
      if (state.expanded.has(br.id)) visit(groups.get(br.id) || [], [...rails, !last]);
    });
  }
  if (filtered) {
    for (const br of s.branches) if (matchesBranch(br, state)) rows.push({br, rails: [], last: true});
  } else visit(groups.get(SESSION_ROOT) || [], []);
  state.count = filtered ? '匹配 ' + rows.length + ' 条分支' : '分叉路径';
  const html = rows.map(({br, rails, last}) => {
    const parent = byId.get(branchParentId(br));
    const source = parent ? '分自 ' + parent.name : '从会话起点开始';
    const title = br.name + ' · ' + source;
    const active = br.id === bid;
    const hasChildren = groups.has(br.id) && !filtered;
    // Keep the outer guides continuous. Deeper rows name their parent explicitly.
    const visibleRails = rails.slice(0,4);
    const lines = visibleRails.map((_, i) => '<i class="rail' +
      (i === rails.length - 1 ? (last ? ' end' : ' fork') : rails[i + 1] ? ' through' : '') + '"></i>').join('');
    const toggle = hasChildren ? '<button class="branch-fold" data-act="tree-fold" data-id="' + E(br.id) +
      '" aria-label="' + E((state.expanded.has(br.id) ? '收起' : '展开') + br.name + '的子分支') +
      '" aria-expanded="' + state.expanded.has(br.id) + '">' + I(state.expanded.has(br.id) ? 'down' : 'chev') + '</button>' :
      '<span class="tree-leaf">' + I('branch') + '</span>';
    return '<div class="tree-row' + (active ? ' is-active' : '') + '">' +
      '<span class="branch-rails" aria-hidden="true">' + lines + '</span>' + toggle +
      '<button class="tree-link" data-act="tree-branch" data-id="' + E(br.id) + '" title="' + E(title) +
      '" aria-current="' + (active ? 'page' : 'false') + '"><span class="tree-name">' + E(br.name) +
      ((filtered || rails.length > 4) ? '<small>' + E(source) + '</small>' : '') + '</span>' +
      branchStatus(br) + '</button></div>';
  }).join('');
  return html || '<div class="empty">没有匹配的分支</div>';
}
function filterDirectory() {
  const state = currentDirectory(sNow());
  state.query = $('#tree-query').value;
  state.status = $('#tree-status').value;
  $('#tree-results').innerHTML = branchRows(sNow(), state);
  $('#tree-total').textContent = state.count;
  $('#tree-results').scrollTop = 0;
}
function locateBranch() {
  const state = currentDirectory(sNow());
  revealParents(sNow(), state);
  $('#tree-query').value = $('#tree-status').value = '';
  filterDirectory();
  const active = $('.tree-row.is-active .tree-link');
  active?.scrollIntoView({block:'center'});
  active?.focus({preventScroll:true});
}
function toggleRelations(show) {
  saveScroll();
  mobileNav = false;
  relationsOpen = show;
  if (show) {
    const state = currentDirectory(sNow());
    state.query = state.status = '';
    revealParents(sNow(), state);
  }
  render();
  if (show) {
    const panel = $('#relations');
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      panel?.animate([{opacity:0,clipPath:'inset(0 0 0 14px)'},{opacity:1,clipPath:'inset(0)'}],{duration:165,easing:'ease-out'});
    }
    $('#tree-query')?.focus({preventScroll:true});
  } else $('.relations-toggle')?.focus({preventScroll:true});
}
function enterRelatedBranch(id) {
  const s = sNow(), br = getB(s,id);
  if (!br) return;
  if (compactRelations.matches) relationsOpen = false;
  const state = currentDirectory(s);
  state.query = state.status = '';
  state.branch = null;
  foldedSession = null;
  go(s,br);
  if (relationsOpen) $('.tree-row.is-active .tree-link')?.focus({preventScroll:true});
  else $('.relations-toggle')?.focus({preventScroll:true});
}
function relationKeys(event) {
  if (!relationsOpen || $('#modal').open) return false;
  const key = event.key;
  if (key === 'Escape' && (compactRelations.matches || event.target.closest('#relations,.relations-toggle'))) {
    event.preventDefault();
    if (event.target.id === 'tree-query' && event.target.value) {
      event.target.value = '';
      filterDirectory();
    } else toggleRelations(false);
    return true;
  }
  if (!event.target.matches('#tree-query,.tree-link')) return false;
  if (!['ArrowDown','ArrowUp','Enter'].includes(key)) return false;
  if (key === 'Enter' && event.target.id !== 'tree-query') return false;
  event.preventDefault();
  const items = Array.from(document.querySelectorAll('.tree-link'));
  if (!items.length) return true;
  if (key === 'Enter') {
    if (!event.repeat) items[0].click();
  } else {
    const index = items.indexOf(event.target);
    const next = index < 0 ? (key === 'ArrowDown' ? 0 : items.length-1) :
      (index + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  }
  return true;
}

function showOrigin(s, b) {
  const origin = b.origin, parent = getB(s, origin?.branch);
  if (!parent) return;
  inspectedOrigin = {branch:parent.id, path:origin.sourcePath || origin.path, omitted:origin.omitted};
  const [segment, record] = origin.point.split('/');
  const fromRoot = origin.point === SESSION_ROOT;
  openModal('分叉来源 · ' + b.name, prop(fromRoot ? '创建时所在分支' : '来源分支', E(parent.name)) +
    (fromRoot ? prop('分叉位置', '会话起点 · Ω') + '<p>从空上下文开始。</p>' :
      prop('分叉位置', '<code>' + E(record) + '</code>') + segmentDetails(s, segment, [record], origin.omitted || [])),
    btn('关闭', 'close') + btn('查看分叉时的上下文', 'origin-context', '', 'btn primary'));
}
