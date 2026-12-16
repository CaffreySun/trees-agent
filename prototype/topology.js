'use strict';

// Each leaf owns a horizontal lane. Parents sit between their outermost children.
// Branch IDs, not the order of search results, define every edge in the graph.
function layoutBranches(session) {
  const groups = groupedBranches(session);
  const points = new Map();
  const cardWidth = 200, cardHeight = 68, column = 250, line = 108;
  let lanes = 0, deepest = 0;
  function place(id, depth) {
    deepest = Math.max(deepest, depth);
    const children = (groups.get(id) || []).map(child => place(child.id, depth + 1));
    const y = children.length ? (children[0].y + children.at(-1).y) / 2 : lanes++ * line;
    const point = {x:depth * column, y};
    points.set(id, point);
    return point;
  }
  place(SESSION_ROOT,0);
  return {
    points, cardWidth, cardHeight, width:deepest * column + cardWidth,
    height:Math.max(0, lanes - 1) * line + cardHeight,
  };
}

// Route messages through the gaps between cards. Opposite directions use
// separate ports, leaving the middle of each card for its branch path.
function messagePath(from, to, {points, cardWidth:w, cardHeight:h, height}) {
  const a = points.get(from), b = points.get(to);
  if (a.x === b.x) {
    const down = a.y < b.y;
    if (Math.abs(a.y-b.y) < h*2) {
      const x = a.x + w * (down ? .6 : .4);
      return 'M' + x + ' ' + (down ? a.y+h : a.y) + ' V' + (down ? b.y-3 : b.y+h+3);
    }
    const x = down ? a.x+w : a.x, sign = down ? 1 : -1;
    return 'M' + x + ' ' + (a.y+h-14) + ' h' + sign*18 + ' V' + (b.y+14) + ' h' + -sign*15;
  }
  const right = a.x < b.x, offset = right ? h-14 : 14, sign = right ? 1 : -1;
  const x = right ? a.x+w : a.x, y = a.y+offset;
  const endX = (right ? b.x : b.x+w) - sign*3, endY = b.y+offset;
  const start = 'M' + x + ' ' + y;
  if (Math.abs(x-endX) < w) {
    const mid = (x+endX)/2;
    return start + ' C' + mid + ' ' + y + ' ' + mid + ' ' + endY + ' ' + endX + ' ' + endY;
  }
  return start + ' h' + sign*18 + ' V' + (right ? height+16 : -16) +
    ' H' + (endX-sign*15) + ' V' + endY + ' H' + endX;
}

function messageRoutes(s, branches) {
  const pairs = new Map();
  let written = 0;
  for (const {from,to,record} of s.transfers) {
    const key = from + '/' + to;
    if (!pairs.has(key)) pairs.set(key, {from,to,written:0,queued:0});
    if (record) {
      pairs.get(key).written++;
      written++;
    } else pairs.get(key).queued++;
  }
  const counts = (done, queued) => [done && '已写入 ' + done, queued && '排队中 ' + queued].filter(Boolean).join(' · ');
  const items = [];
  if (pairs.size > 1) items.push(['all', '全部消息 · ' + counts(written, s.transfers.length-written)]);
  for (const [key,pair] of pairs) {
    const direction = branches.get(pair.from).name + ' → ' + branches.get(pair.to).name;
    items.push([key, direction + ' · ' + counts(pair.written,pair.queued)]);
  }
  items.push(['none','隐藏消息连线']);
  return {pairs,items};
}

function showTopology(s, view = null) {
  const layout = layoutBranches(s);
  const {points, cardWidth, cardHeight, width, height} = layout;
  const branches = new Map(s.branches.map(br => [br.id,br]));
  const route = new Set();
  for (let id = bid; id !== SESSION_ROOT; id = branchParentId(branches.get(id))) route.add(id);

  const root = points.get(SESSION_ROOT);
  const nodes = [
    '<div class="graph-root" title="' + E(s.name) + '" style="left:0;top:' + root.y + 'px">' +
      '<span class="graph-glyph">' + I('chat') + '</span><span class="graph-label"><strong>' +
      E(s.name) + '</strong><small>会话起点 · Ω</small></span></div>'
  ];
  const paths = [];
  for (const br of s.branches) {
    const {x,y} = points.get(br.id);
    const parentId = branchParentId(br);
    const parent = points.get(parentId);
    const active = bid === br.id;
    const sx = parent.x + cardWidth, sy = parent.y + cardHeight/2;
    const ey = y + cardHeight/2, middle = (sx+x)/2;
    paths.push('<path data-from="' + E(parentId) + '" data-to="' + E(br.id) +
      '" class="' + (route.has(br.id) ? 'lineage' : '') +
      '" d="M' + sx + ' ' + sy + ' C' + middle + ' ' + sy + ' ' + middle + ' ' + ey + ' ' + x + ' ' + ey + '"/>');
    const title = br.name + (parentId === SESSION_ROOT ? ' · 从会话起点开始' : ' · 分自 ' + branches.get(parentId).name);
    nodes.push('<button class="graph-node' + (active ? ' active' : route.has(br.id) ? ' parent' : '') +
      '" aria-current="' + (active ? 'page' : 'false') + '" data-act="tree-branch" data-id="' + E(br.id) +
      '" title="' + E(title) + '" style="left:' + x + 'px;top:' + y + 'px"><span class="graph-glyph">' +
      I('branch') + '</span><span class="graph-label"><strong>' + E(br.name) +
      '</strong><small class="' + br.state + '">' + (active ? '当前 · ' : '') + E(statusNames[br.state]) +
      '</small></span></button>');
  }
  openModal('分支拓扑图 · ' + s.name,
    '<div class="graph-bar"><div class="graph-key"><span>' + s.branches.length + ' 条分支</span>' +
    '<span><i></i>分支路径</span>' +
    '<span><i class="lineage"></i>当前路径</span></div>' +
    '<div class="graph-controls">' + ib('缩小','zoom-out','minus') +
    '<output id="zoom-label" title="滚轮缩放，拖动空白处平移"></output>' + ib('放大','zoom-in','plus') + ib('适应窗口','fit-tree','expand') +
    btn('定位当前','center-tree','','textact','locate') + '</div></div>' +
    '<div class="graph-canvas" aria-label="分支拓扑画布" aria-description="滚轮缩放，拖动空白处平移" tabindex="0"><div class="graph-area">' +
    '<div class="graph-plane' + (width <= 950 && height <= 284 ? ' compact' : '') + '" style="width:' + width + 'px;height:' + height + 'px;--node-w:' + cardWidth +
    'px;--node-h:' + cardHeight + 'px"><svg aria-hidden="true" width="' + width + '" height="' + height + '">' +
    paths.join('') + '<defs><marker id="message-arrow" markerWidth="10" markerHeight="10" refX="9" refY="5" ' +
    'orient="auto" markerUnits="userSpaceOnUse"><polygon points="0,0 10,5 0,10"/></marker></defs>' +
    '<g class="message-links"></g></svg>' + nodes.join('') + '</div></div></div>' +
    '<label class="graph-messages" hidden><span>分支消息</span><select id="message-route"></select></label>', '', 'topology-dialog');
  const canvas = $('.graph-canvas'), area = $('.graph-area'), plane = $('.graph-plane');
  const here = points.get(bid);
  const center = {x:width/2,y:height/2};
  const current = {x:here.x+cardWidth/2, y:here.y+cardHeight/2};
  let scale = 1, padX = 0, padY = 0, dx = 0, dy = 0;
  const viewportCenter = () => ({
    x:(canvas.scrollLeft - padX/2 - dx)/scale,
    y:(canvas.scrollTop - padY/2 - dy)/scale,
  });
  const fit = () => Math.max(.01, Math.min((canvas.clientWidth-48)/width, (canvas.clientHeight-48)/height, 1));
  function paint(next, target, pointer) {
    const x = target?.x ?? (canvas.scrollLeft + (pointer?.x ?? canvas.clientWidth/2) - padX - dx)/scale;
    const y = target?.y ?? (canvas.scrollTop + (pointer?.y ?? canvas.clientHeight/2) - padY - dy)/scale;
    const zoom = Math.max(Math.min(fit(),.25),Math.min(1.6,next));
    if (pointer && zoom === scale) return;
    scale = zoom;
    // Leave room for a node under the pointer even when zooming out near a corner.
    padX = canvas.clientWidth;
    padY = canvas.clientHeight;
    area.style.width = width*scale + 2*padX + 'px';
    area.style.height = height*scale + 2*padY + 'px';
    // Keep the outermost generations in view when focusing an end node.
    const offset = (value,total,pad,anchor) => {
      if (anchor != null) return pad + value*scale - anchor;
      const limit = Math.max(0, total*scale/2 - pad/2 + 24);
      return pad/2 + total*scale/2 + Math.max(-limit, Math.min(limit, (value - total/2) * scale));
    };
    const left = offset(x,width,padX,pointer?.x), top = offset(y,height,padY,pointer?.y);
    canvas.scrollLeft = left;
    canvas.scrollTop = top;
    // Browsers may round scroll positions. Keep fractional motion in the transform
    // so successive small wheel events zoom around the same graph coordinate.
    const fraction = n => Math.abs(n) < 1 ? n : 0;
    dx = fraction(canvas.scrollLeft - left);
    dy = fraction(canvas.scrollTop - top);
    plane.style.transform = 'translate(' + (padX+dx) + 'px,' + (padY+dy) + 'px) scale(' + scale + ')';
    $('#zoom-label').textContent = Math.round(scale*100) + '%';
    $('.graph-controls [data-act="zoom-in"]').disabled = scale >= 1.599;
    $('.graph-controls [data-act="zoom-out"]').disabled = scale <= Math.min(fit(),.25) + .001;
  }
  $('.graph-controls').onclick = event => {
    const action = event.target.closest('button')?.dataset.act;
    if (!action) return;
    event.stopPropagation();
    if (action === 'fit-tree') paint(fit(),center);
    else if (action === 'center-tree') paint(1,current);
    else paint(scale*(action === 'zoom-in' ? 1.25 : .8));
  };
  let drag;
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    if (!event.deltaY || drag) return;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 :
      event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? canvas.clientHeight : 1;
    const bounds = canvas.getBoundingClientRect();
    const pointer = {
      x:event.clientX - bounds.left - canvas.clientLeft,
      y:event.clientY - bounds.top - canvas.clientTop,
    };
    paint(scale * Math.exp(-event.deltaY * unit * .002), null, pointer);
  }, {passive:false});
  canvas.onpointerdown = e => {
    if (e.pointerType === 'touch' || e.button !== 0 || e.target.closest('button')) return;
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('grabbing');
    drag = {x:e.clientX, y:e.clientY, left:canvas.scrollLeft, top:canvas.scrollTop};
  };
  canvas.onpointermove = e => {
    if (!drag) return;
    canvas.scrollLeft = drag.left + drag.x - e.clientX;
    canvas.scrollTop = drag.top + drag.y - e.clientY;
  };
  canvas.onlostpointercapture = () => { drag = null; canvas.classList.remove('grabbing'); };
  const picker = $('#message-route');
  // A single direction is displayed by default, without narrowing the view.
  let selectedRoute = view?.selectedRoute ?? 'all';
  function updateMessages(session) {
    const {pairs,items} = messageRoutes(session,branches);
    picker.parentElement.hidden = !pairs.size;
    if (selectedRoute !== 'none' && !pairs.has(selectedRoute)) selectedRoute = 'all';
    picker.innerHTML = items.map(([id,label]) => option(id,label,selectedRoute)).join('');
    function draw() {
      const links = [];
      for (const [key,{from,to}] of pairs) {
        if (selectedRoute !== 'all' && selectedRoute !== key) continue;
        links.push('<path data-from="' + E(from) + '" data-to="' + E(to) +
          '" marker-end="url(#message-arrow)" d="' + messagePath(from,to,layout) + '"/>');
      }
      $('.message-links').innerHTML = links.join('');
      picker.title = picker.selectedOptions[0].textContent;
    }
    picker.onchange = () => {
      selectedRoute = picker.value;
      draw();
      const pair = pairs.get(selectedRoute);
      if (!pair) return;
      const a = points.get(pair.from), b = points.get(pair.to);
      if (Math.abs(a.x-b.x) > 2*cardWidth) return paint(fit(),center);
      paint(Math.min(1,(canvas.clientWidth-48)/(Math.abs(a.x-b.x)+cardWidth),
        (canvas.clientHeight-48)/(Math.abs(a.y-b.y)+cardHeight)),
        {x:(a.x+b.x+cardWidth)/2, y:(a.y+b.y+cardHeight)/2});
    };
    draw();
  }
  canvas.updateTopology = session => {
    if (session.branches.length !== branches.size || session.branches.some(b => branches.get(b.id)?.name !== b.name)) {
      disconnect();
      return showTopology(session, {scale, center:viewportCenter(), selectedRoute});
    }
    for (const node of plane.querySelectorAll('.graph-node')) {
      const state = getB(session,node.dataset.id).state;
      const label = node.querySelector('small');
      label.className = state;
      label.textContent = (node.dataset.id === bid ? '当前 · ' : '') + statusNames[state];
    }
    updateMessages(session);
  };
  updateMessages(s);
  const initial = fit();
  if (view) paint(view.scale,view.center);
  else if (initial >= .72) paint(initial, center);
  else paint(1, current);
  const observer = new ResizeObserver(() => {
    if (!canvas.isConnected || !$('#modal').open) return disconnect();
    if (padX !== canvas.clientWidth || padY !== canvas.clientHeight) paint(scale,viewportCenter());
  });
  function disconnect() {
    observer.disconnect();
    $('#modal').removeEventListener('close',disconnect);
  }
  observer.observe(canvas);
  $('#modal').addEventListener('close',disconnect);
}
