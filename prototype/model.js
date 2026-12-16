'use strict';
const example = new URLSearchParams(location.search).get('example');
const largeTreeExample = example === 'large-tree' || example === 'deep-branches';
const demoSuffix = largeTreeExample || ['workspaces','auto-compress','tool-results'].includes(example) ? '.' + example : '';
const STORE = 'trees.workbench.prototype.1' + demoSuffix;
const VIEW_STORE = 'trees.view' + demoSuffix;
const uid = (prefix) => prefix + '-' + crypto.randomUUID().slice(0, 8);
const stamp = () => new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
const statusNames = { idle: '空闲', run: '执行中', wait: '等待共享响应', stop: '已停止' };
const firstModels = [
  {
    id: 'm1',
    provider: 'Anthropic',
    name: 'Claude Sonnet 4',
    endpoint: 'https://api.anthropic.com',
    env: 'ANTHROPIC_API_KEY',
  },
  {
    id: 'm2',
    provider: 'OpenAI',
    name: 'GPT-4.1',
    endpoint: 'https://api.openai.com/v1',
    env: 'OPENAI_API_KEY',
  },
];
// Stand-in for Agent naming in the offline prototype. Run once for a new session.
function demoSessionTitle(task) {
  const firstLine = task.trim().split(/[\r\n。！？!?]/u, 1)[0] || task.trim();
  const subject = firstLine.replace(/^(?:(?:麻烦|请)?帮我|我想要?|please\s+)/iu, '').trim();
  const chars = Array.from(subject || firstLine);
  return chars.length > 30 ? chars.slice(0, 29).join('').trimEnd() + '…' : chars.join('');
}
function makeSession(name, workspace) {
  const s = {
    id: uid('session'),
    name,
    workspace,
    archived: false,
    branches: [],
    segments: {},
    records: {},
    transfers: [],
  };
  return s;
}
function makeBranch(s, name, model, origin = null) {
  if (origin) {
    const from = origin.omitted ?? s.branches.find(x => x.id === origin.branch)?.omitted;
    origin.omitted = omittedOn(s, origin.path, from);
  }
  const b = {
    id: uid('b'),
    name,
    model,
    origin,
    path: origin ? [...origin.path] : [],
    omitted: origin?.omitted || [],
    versions: [],
    queue: [],
    pending: [],
    state: 'idle',
    active: null,
    resume: false,
  };
  s.branches.push(b);
  return b;
}
function record(s, role, body, extra = {}) {
  const id = uid('r');
  s.records[id] = { id, role, body, time: stamp(), ...extra };
  return id;
}
function segment(s, title, records) {
  const id = uid('s');
  s.segments[id] = { id, title, records };
  return id;
}
// A snapshot limits what is visible without relocating the original nodes.
function nodePoint(sg, recordId) {
  return sg.points?.[recordId] || (sg.snapshotOf || sg.id) + '/' + recordId;
}
// Splitting a segment for display or continuing an interrupted turn does not
// relocate its existing records. Compression of an earlier range does.
function copyPrefix(s, sg, records = sg.records) {
  const id = segment(s, sg.title, [...records]);
  s.segments[id].points = Object.fromEntries(records.map(rid => [rid, nodePoint(sg, rid)]));
  return id;
}
function tailPoint(s, path) {
  const seg = s.segments[path.at(-1)];
  return seg ? nodePoint(seg, seg.records.at(-1)) : 'Ω';
}
function fixture() {
  const w = {
    id: uid('w'),
    name: 'Atlas Web',
    dir: '~/work/atlas-web',
    model: '',
    skills: ['frontend-check'],
    rules: 'AGENTS.md',
  };
  const s = makeSession('列表页改版', w.id);
  const b = makeBranch(s, '需求梳理', 'm1');
  function turn(title, q, a, time, tools = []) {
    return segment(s, title, [record(s, 'user', q, { time }), record(s, 'agent', a, { time, tools })]);
  }
  const brief = turn(
    '确认改版范围',
    '这次列表改版先解决加载更多、空列表和失败重试，接口和前端可以分头推进。',
    '已确认范围。接口分支负责分页契约，前端分支整理交互，最后在回归分支验证三种状态。',
    '14:08',
  );
  b.path = [brief];
  const fork = (parent, name, path) =>
    makeBranch(s, name, parent.model, { branch: parent.id, path: [...path], point: tailPoint(s, path) });
  const api = fork(b, '接口约定', [brief]),
    front = fork(b, '前端实现', [brief]);
  const contract = turn(
    '确认游标分页约定',
    '请确认列表接口返回哪些分页字段。',
    '采用游标分页。下一页使用 next_cursor；为空时停止加载。失败重试沿用当前游标。',
    '14:19',
    [
      {
        name: '读取文件',
        input: 'src/api/list.ts',
        result: 'ListPage { items: Item[]; next_cursor: string | null }',
        status: '已完成',
      },
    ],
  );
  api.path.push(contract);
  const refs = { branch: api.id, path: [...api.path], ids: [contract] };
  const dispatch = record(s, 'agent', '已将分页约定发送至前端实现。', {
    time: '14:22',
    tools: [
      {
        name: '发送分支消息',
        input: '目标：前端实现 · 引用：确认游标分页约定',
        result: '消息已投递到目标队列。',
        status: '已完成',
      },
    ],
  });
  api.path.push(
    segment(s, '向前端发送约定', [record(s, 'user', '把这份约定发给前端。', { time: '14:22' }), dispatch]),
  );
  const msg = record(s, 'branch', '使用 next_cursor 加载下一页，失败时保留列表和当前游标。', {
    time: '14:22',
    sender: api.id,
    actor: 'Agent',
    refs,
    sendPoint: tailPoint(s, api.path),
  });
  const receipt = segment(s, '接收接口约定', [
    msg,
    record(s, 'agent', '已收到接口约定，后续实现会保留已加载内容。', { time: '14:23' }),
  ]);
  s.records[msg].receivePoint = receipt + '/' + msg;
  front.path.push(receipt);
  s.transfers.push({ from: api.id, to: front.id, record: msg });
  const qa = fork(front, '回归验证', [...front.path]);
  qa.model = 'm2';
  const work = turn(
    '整理前端实现步骤',
    '根据接口约定，整理列表页的分页实现步骤。',
    '已对照列表组件和接口定义，前端实现分为三步。\n1. 首次加载拉取第一页，保存返回的游标。\n2. 加载更多时追加列表项，游标为空时收起入口。\n3. 请求失败保留已加载内容，重试时复用原游标。',
    '14:32',
    [
      {
        name: '读取文件',
        input: 'src/views/ItemList.tsx',
        result: 'const { items, next_cursor } = await fetchItems(cursor)',
        status: '已完成',
      },
      {
        name: '读取文件',
        input: 'src/api/list.ts',
        result: 'fetchItems(cursor?: string): Promise<ListPage>',
        status: '已完成',
      },
    ],
  );
  front.path.push(work);
  qa.path.push(
    turn(
      '检查失败重试',
      '检查超时后是否保留列表。',
      '超时用例失败，当前重试按钮清空了已加载的列表。修复后需要复测。',
      '14:28',
      [
        {
          name: '执行命令',
          input: 'pnpm test list-retry',
          result: 'FAIL · E104 · expected 20 existing items, received 0',
          status: '失败',
        },
      ],
    ),
  );
  qa.state = 'stop';
  qa.resume = true;
  b.path.push(
    turn(
      '分支分工',
      '确认这一轮的工作分工。',
      '接口负责契约，前端负责实现。回归验证这轮要同时覆盖离线和超时吗？',
      '14:24',
    ),
  );
  const s2 = makeSession('接口错误处理', w.id),
    diag = makeBranch(s2, '错误排查', 'm1');
  const q = record(s2, 'user', '请复查加载失败后丢失列表的问题，再把关键错误发给验证分支。', {
    time: '10:09',
  });
  const inspect = record(s2, 'agent', '已定位重试逻辑。', {
    time: '10:10',
    tools: [
      {
        name: '读取文件',
        input: 'src/views/ItemList.tsx',
        result: 'retry() clears existing items before fetch',
        status: '已完成',
      },
      {
        name: '执行命令',
        input: 'pnpm test list-retry',
        result: 'E104 · expected 20, received 0',
        status: '失败',
      },
    ],
  });
  const forkRecord = record(s2, 'agent', '已从检查完成的位置创建验证分支，交由该分支复测。', {
    time: '10:11',
    tools: [
      {
        name: '创建分支',
        input: '来源：错误排查 · 分叉点：' + inspect,
        result: '已创建「重试验证」，沿用来源模型。',
        status: '已完成',
      },
    ],
  });
  const full = segment(s2, '定位失败原因', [q, inspect, forkRecord]);
  const partial = copyPrefix(s2, s2.segments[full], [q, inspect]);
  diag.path = [full];
  const probe = makeBranch(s2, '重试验证', 'm1', {
    branch: diag.id,
    path: [partial],
    sourcePath: [full],
    point: full + '/' + inspect,
  });
  probe.path.push(
    segment(s2, '复查失败重试', [
      record(s2, 'branch', '请确认失败时保留已有条目。', {
        time: '10:11',
        actor: 'Agent',
        sender: diag.id,
        sendPoint: full + '/' + forkRecord,
      }),
      record(s2, 'agent', '已准备复测用例。', {
        time: '10:12',
        tools: [
          {
            name: '写入文件',
            input: 'tests/list-retry.spec.ts',
            result: '新增失败后保留列表的测试。',
            status: '已完成',
          },
        ],
      }),
    ]),
  );
  const incoming = s2.segments[probe.path.at(-1)].records[0];
  s2.records[incoming].receivePoint = probe.path.at(-1) + '/' + incoming;
  s2.transfers.push({ from: diag.id, to: probe.id, record: incoming });
  diag.path.push(
    segment(s2, '修正错误处理', [
      record(s2, 'user', '修正重试逻辑，再运行验证。', { time: '10:14' }),
      record(s2, 'agent', '已保留原列表。执行被停止，远端任务的最终结果仍需核实。', {
        time: '10:15',
        interrupted: true,
        tools: [
          {
            name: '编辑文件',
            input: 'src/views/ItemList.tsx',
            result: '删除重试前的清空操作。',
            status: '已完成',
          },
          { name: '执行命令', input: 'pnpm test list-retry', result: '当前进程已终止。', status: '已中止' },
          {
            name: '执行命令',
            input: 'pnpm run remote-check',
            result: '远端已接收请求，最终结果未返回。',
            status: '结果未知',
          },
          { name: '执行命令', input: 'pnpm lint', result: '停止时这项调用尚未启动。', status: '确定未执行' },
        ],
      }),
    ]),
  );
  diag.state = 'stop';
  diag.resume = true;

  const sendResult = record(s2, 'agent', '已投递复查结论。', {
    time: '10:16',
    tools: [
      {
        name: '发送分支消息',
        input: '选中记录 ' + inspect + ' · 目标：重试验证',
        result: '已投递，目标接收位置在写入时生成。',
        status: '已完成',
      },
    ],
  });
  const sentTurn = segment(s2, '发送复查依据', [
    record(s2, 'user', '把失败依据发给重试验证。', { time: '10:16' }),
    sendResult,
  ]);
  diag.path.push(sentTurn);
  diag.state = 'idle';
  diag.resume = false;
  // The agent selected the earlier log from the input to the sending turn.
  const prompt = copyPrefix(s2, s2.segments[sentTurn], s2.segments[sentTurn].records.slice(0, -1));
  const exact = { branch: diag.id, path: [...diag.path.slice(0, -1), prompt], ids: [full], records: [inspect] };
  const quoted = record(s2, 'branch', '重试前清空条目导致回归用例失败。', {
    actor: 'Agent',
    sender: diag.id,
    time: '10:16',
    sendPoint: tailPoint(s2, diag.path),
    refs: exact,
  });
  const check = segment(s2, '核对工具记录', [
    quoted,
    record(s2, 'agent', '已核对原始日志和文件读取结果。', {
      time: '10:17',
      tools: [
        {
          name: '检索历史',
          input: '范围：消息引用的原文 · 查询 E104',
          result: 'E104 · expected 20, received 0',
          origin: { branch: diag.id, path: exact.path, rid: inspect, tip: tailPoint(s2, exact.path) },
          status: '已完成',
        },
      ],
    }),
  ]);
  probe.path.push(check);
  s2.records[quoted].receivePoint = check + '/' + quoted;
  s2.transfers.push({ from: diag.id, to: probe.id, record: quoted });
  const self = record(s2, 'agent', '重试前清空了已有条目，请求失败后原来的列表也就丢失了。', {
    time: '10:18',
    tools: [compressionTool(true)],
  });
  const before = segment(s2, '归纳复查结论', [
    record(s2, 'user', '保留复查结论并压缩本次响应。', { time: '10:18' }),
    self,
  ]);
  probe.path.push(before);
  probe.versions.unshift({ id: uid('v'), time: '10:18', path: [...probe.path] });
  const summary = record(s2, 'summary', '验证记录显示，重试前清空已有条目会导致列表丢失。', {
    time: '10:18',
    refs: { branch: probe.id, path: [...probe.path], ids: [before], records: [self] },
  });
  const kept = copyPrefix(s2, s2.segments[before], [s2.segments[before].records[0]]);
  s2.segments[kept].title = '复查请求';
  probe.path.splice(-1, 1, kept, segment(s2, '压缩摘要', [summary]));
  const s3 = makeSession('发布前检查', w.id),
    release = makeBranch(s3, '发布检查', 'm2');
  release.path = [
    segment(s3, '核对发布记录', [record(s3, 'user', '请核对本次发布记录。', { time: '09:40' })]),
  ];
  release.state = 'stop';
  release.resume = true;
  release.fault = '连接失败';
  const gate = makeBranch(s3, '发布复核', 'm2', {
    branch: release.id,
    path: [...release.path],
    point: tailPoint(s3, release.path),
  });
  gate.path.push(
    segment(s3, '通知发布检查', [
      record(s3, 'user', '请提醒发布检查保留构建日志。', { time: '09:41' }),
      record(s3, 'agent', '消息已进入发布检查队列。', {
        time: '09:41',
        tools: [{ name: '发送分支消息', input: '目标：发布检查', result: '已投递', status: '已完成' }],
      }),
    ]),
  );
  const queued = newDraftMessage('请保留本次构建日志。', {
    sender: gate.id,
    actor: 'Agent',
    sendPoint: tailPoint(s3, gate.path),
  });
  release.queue.push(queued);
  s3.transfers.push({ from: gate.id, to: release.id, queue: queued.id });

  const apiProject = { id: uid('w'), name: 'Atlas API', dir: '~/work/atlas-api', model: '', skills: [], rules: 'AGENTS.md' };
  const apiSession = makeSession('分页接口契约', apiProject.id);
  const contractBranch = makeBranch(apiSession, '接口设计', 'm2');
  contractBranch.path.push(segment(apiSession, '确认响应字段', [
    record(apiSession, 'user', '分页接口返回哪些字段？', { time: '11:03' }),
    record(apiSession, 'agent', '返回 items 和 next_cursor。最后一页的 next_cursor 为空。', { time: '11:03' }),
  ]));
  return {
    workspaces: [w, apiProject],
    sessions: [s, s2, s3, apiSession],
    models: structuredClone(firstModels),
    defaultModel: 'm1',
    start: { w: w.id, s: s.id, b: front.id },
  };
}
// Only the returned page belongs to the record. The remaining lines stand
// in for a pinned source, never for another execution of a command.
function toolResultFixture() {
  const data = fixture(), w = data.workspaces[0];
  const s = makeSession('重试日志排查', w.id);
  const a = makeBranch(s, '日志排查', 'm1');
  const rows = Array.from({length:160}, (_, i) => {
    const n = i + 1;
    const event = n === 30 ? 'E104 upstream timeout' : n === 132 ? 'RETRY_OK cached items retained' :
      'cursor=' + (20 * n) + ' items=20 latency=' + (16 + i % 24) + 'ms';
    return String(n).padStart(3,'0') + '  14:' + String(10 + Math.floor(i / 60)) + ':' +
      String(i % 60).padStart(2,'0') + '  GET /v1/list  ' + event;
  });
  const q = record(s, 'user', '先看重试日志，核对接口超时和重试次数。');
  const r = record(s, 'agent', '我先对照日志和重试配置。', {tools:[
    {name:'读取文件', input:'logs/list-retry.log', status:'已完成',
      result:rows.slice(0,100).join('\n'), page:{start:1,end:100,total:rows.length}},
    {name:'读取文件', input:'config/retry.toml', status:'已完成', result:'retry_limit = 3'},
  ]});
  // These lines belong to the original read, outside the searchable history.
  s.remaining = { [resultKey(s.records[r],0)]: {start:101,lines:rows.slice(100)} };
  const sg = segment(s, '对照重试日志与配置', [q,r]);
  const prefix = copyPrefix(s, s.segments[sg]);
  makeBranch(s, '独立复核', 'm2', {branch:a.id,path:[prefix],point:tailPoint(s,[prefix])});
  const answer = record(s, 'agent', '第 30 行记录了接口超时，最多重试 3 次。还要看后面的日志才能确认重试是否成功。', {
    requestView:{branch:a.id, model:data.models[0].name, provider:data.models[0].provider, dir:w.dir, items:[q,r]},
  });
  s.segments[sg].records.push(answer);
  a.path = [sg];
  a.usedToolRecords = [r];
  data.sessions.unshift(s);
  data.start = {w:w.id,s:s.id,b:a.id};
  return data;
}
function largeTreeFixture() {
  const data = fixture(),
    s = data.sessions[0];
  s.name = '列表页改版 · 规模样例';
  s.description = '布局评审样例，含 120 条分支和 10,000 条历史记录。';
  const [root, api, client, qa] = s.branches;
  const areas = [
    '首屏加载',
    '断网恢复',
    '游标边界',
    '空列表',
    '筛选切换',
    '排序保持',
    '取消请求',
    '并发响应',
    '错误重试',
    '缓存失效',
    '返回列表',
    '分页终止',
  ];
  const stages = ['约定', '实现', '回归', '复查', '异常处理', '验收', '边界验证', '集成', '复测', '兼容性'];
  for (let i = 0; s.branches.length < 120; i++) {
    const stage = Math.floor(i / areas.length);
    const parent =
      stage === 0
        ? [root, api, client, qa][i % 4]
        : s.branches[4 + (stage - 1) * areas.length + (i % areas.length)];
    const path = parent.path.slice(0, 2),
      name = areas[i % areas.length] + ' · ' + stages[stage];
    const b = makeBranch(s, name, parent.model, { branch: parent.id, path, point: tailPoint(s, path) });
    const task = record(s, 'user', '核对「' + name + '」的已知条件。', { time: '14:40' });
    const reply = record(s, 'agent', '本次核对沿用上一步的分页约定。', { time: '14:41' });
    b.path.push(segment(s, name, [task, reply]));
    if (i % 11 === 0) {
      b.state = 'stop';
      b.resume = true;
    }
  }
  const remaining = 10000 - Object.keys(s.records).length;
  for (let i = 0; i < remaining; i += 2) {
    const round = Math.floor(i / 2) + 1,
      area = areas[(round - 1) % areas.length],
      key = '样例 ' + round;
    const q = 'scale-' + i;
    s.records[q] = { id: q, role: 'user', body: key + '：核对' + area + '时的分页行为。', time: '15:00' };
    const records = [q];
    if (i + 1 < remaining) {
      const r = 'scale-' + (i + 1);
      s.records[r] = {
        id: r,
        role: 'agent',
        body: key + '：已核对本轮输入与游标，保留结果供回查。',
        time: '15:01',
      };
      records.push(r);
    }
    const id = 'scale-segment-' + round;
    s.segments[id] = { id, title: area + ' · ' + key, records };
    client.path.push(id);
  }
  // Dedicated review fixture, kept separate from the long-history demo and normal sessions.
  if (example === 'deep-branches') {
    data.start.b = s.branches.at(-1).id;
    for (let i = 1; i <= 16; i++) {
      const other = makeSession('列表页分页约定和前端实现讨论 ' + i, s.workspace);
      const b = makeBranch(other, '讨论', data.defaultModel);
      const name = areas[(i - 1) % areas.length];
      const task = record(other, 'user', '请核对' + name + '的分页约定。');
      b.path.push(segment(other, name, [task]));
      data.sessions.push(other);
    }
  }
  return data;
}
const viewer = uid('window'),
  presence = STORE + '.window.';
function onlineViewers() {
  try {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(presence) && Date.now() - Number(localStorage.getItem(k)) < 120000)
      .map((k) => k.slice(presence.length));
  } catch {
    return [];
  }
}
function heartbeat() {
  try {
    localStorage.setItem(presence + viewer, String(Date.now()));
  } catch {}
}
heartbeat();
const pulse = setInterval(heartbeat, 25000);
// The timer can move between windows. The branch that started a response never changes.
function interruptRecord(s, r, restarting = false) {
  clearTimeout(timers.get(r.id));
  timers.delete(r.id);
  if (r.selfCompression) settleCompression(r);
  else r.body = restarting ? '演示执行中断，已保留当前进展。' : '响应已中止，已写入的消息仍保留。';
  r.interrupted = true;
  delete r.answer;
  delete r.example;
  for (const tool of r.tools || [])
    if (tool.status === '执行中') {
      tool.status = '已中止';
      tool.result = '读取已中止。';
    }
  r.live = false;
  releaseResponse(s, r.id, !restarting);
}
const timers = new Map();
function loadDemo() {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) {
      const d = JSON.parse(raw),
        open = onlineViewers();
      for (const s of d.sessions) {
        for (const r of Object.values(s.records)) {
          // Refresh just the outdated demonstration in existing local workspaces.
          if (r.tools?.[0]?.name === '压缩上下文' && r.tools[0].input === '选中本次响应；本批最后一个调用')
            r.tools[0] = compressionTool(true);
          if (!r.live) continue;
          r.initiator ??= s.branches.find(b => b.active === r.id && b.state === 'run')?.id;
          if (!open.includes(r.owner) || !r.initiator) interruptRecord(s, r, true);
        }
        for (const b of s.branches) {
          b.pending = b.pending.filter((j) => open.includes(j.owner));
          if (!b.pending.some(j => j.type === 'compress')) delete b.continuing;
          if (b.request && !open.includes(b.request.owner)) {
            b.request = null;
            b.state = 'idle';
            b.resume = true;
          }
          // An idle queue held across a restart needs an explicit trigger.
          // A live compression in another window can still release its own queue.
          if (b.state === 'idle' && b.queue.length && !b.pending.some(j => j.type === 'compress'))
            b.queuePaused = true;
        }
      }
      return d;
    }
  } catch {}
  if (example === 'tool-results') return toolResultFixture();
  return largeTreeExample ? largeTreeFixture() : fixture();
}
let db = loadDemo();
function syncDemo() {
  try {
    const raw = localStorage.getItem(STORE);
    if (raw) {
      const fresh = JSON.parse(raw);
      if (fresh.rev !== db.rev) {
        db = fresh;
        return true;
      }
    }
  } catch {}
  return false;
}
function serialized(action) {
  const run = () => {
    syncDemo();
    return action();
  };
  return navigator.locks && onlineViewers().length > 1 ? navigator.locks.request(STORE, run) : run();
}
const getS = (id) => db.sessions.find((s) => s.id === id);
const getB = (s, id) => s.branches.find((b) => b.id === id);
const modelName = (id) => db.models.find((m) => m.id === id)?.name || '未配置';
function save() {
  db.rev = uid('v');
  try {
    localStorage.setItem(STORE, JSON.stringify(db));
    return true;
  } catch {
    notify('浏览器存储不可用，本次修改仅保留在当前窗口。');
    return false;
  }
}
function rememberPath(s, b, omit = false) {
  const number = 1 + b.versions.filter(v => !!v.omit === omit).length;
  b.versions.unshift({ id: uid('v'), time: stamp(), path: [...b.path], omitted:b.omitted, omit, number });
}
function isReplacement(r) {
  return r?.role === 'summary' || r?.role === 'omission';
}
function omissionRecord(s, refs) {
  const n = refs.records?.length ?? refs.ids.reduce((count, id) => count + s.segments[id].records.length, 0);
  const start = refs.path.indexOf(refs.ids[0]) + 1;
  const end = start + refs.ids.length - 1;
  const first = s.segments[refs.ids[0]], last = s.segments[refs.ids.at(-1)];
  let range = '原第 ' + start + (end === start ? '' : ' 至 ' + end) + ' 段';
  if (refs.records) {
    const from = first.records.indexOf(refs.records[0]) + 1;
    const to = last.records.indexOf(refs.records.at(-1)) + 1;
    range = '原第 ' + start + ' 段第 ' + from + ' 条' +
      (n === 1 ? '' : '至第 ' + end + ' 段第 ' + to + ' 条');
  }
  return record(s, 'omission', '已省略 ' + n + ' 条记录（' + range + '）。可从来源查看原文。', {refs});
}
function summarize(s, ids, focus, only = null) {
  const chunks = ids.map((id) => {
    const sg = s.segments[id],
      rs = sg.records.filter(r => !only || only.has(r)).map((r) => s.records[r]);
    const text = rs.filter((r) => r.role !== 'user').at(-1)?.body || rs.at(-1)?.body || '';
    const lines = text.split(/[。\n]+/).filter(Boolean);
    const terms = (focus || '').match(/[a-zA-Z_]+|[\u4e00-\u9fff]{2}/g) || [];
    return (lines.find((l) => terms.some((t) => l.includes(t))) || lines[0] || '所选记录没有可摘录的正文').slice(0, 110);
  });
  return chunks.join('；') + '。';
}
function newDraftMessage(body, extra = {}) {
  return { id: uid('q'), body, time: stamp(), actor: '用户', ...extra };
}
function enqueue(s, b, q) {
  b.queue.push(q);
  if (q.sender) s.transfers.push({ from: q.sender, to: b.id, queue: q.id,
    sentWith:q.sentWith ?? getB(s,q.sender)?.omitted ?? [] });
  if (b.state === 'idle') {
    b.queuePaused = false;
    processQueue(s, b);
  }
  save();
}
function requestSnapshot(s, b) {
  const model = db.models.find((m) => m.id === b.model);
  return {
    branch: b.id,
    model: model.name,
    provider: model.provider,
    dir: db.workspaces.find((w) => w.id === s.workspace).dir,
    items: b.path.flatMap((id) => s.segments[id].records),
    omitted: b.omitted || [],
  };
}
// Only the example instructions are scripted. Selecting a branch alone never dispatches a message.
function exampleActions(s, ids) {
  const actions = [];
  for (const id of ids) {
    const record = s.records[id];
    if (record.role !== 'user') continue;
    const read = /^请(回查|续读)记录 (r-[a-f0-9]+) 的结果 (\d+)，第 (\d+) 行(起)?。?$/.exec(record.body);
    if (read && example === 'tool-results') {
      actions.push({type:'read', message:id, more:read[1] === '续读', rid:read[2], index:Number(read[3])-1, line:Number(read[4])});
      continue;
    }
    const branches = record.mentions?.filter(item => item.kind === 'branch') || [];
    if (branches.length !== 1) continue;
    const ref = branches[0];
    const before = record.body.slice(0,ref.start).trim();
    const after = record.body.slice(ref.start + ref.text.length).trim();
    if (/^(请)?(查询|查看|查阅|查一下)$/.test(before) && /^的?上下文[。？?]?$/.test(after))
      actions.push({type:'query', target:ref.id});
    const send = /^(?:发消息|发送消息)\s*[：:]\s*([\s\S]+)$/.exec(after);
    if (/^(请)?(给|向|往)$/.test(before) && send?.[1].trim())
      actions.push({type:'send', target:ref.id, body:send[1].trim()});
  }
  return actions;
}

function readSavedLines(s, {rid,index,line,more}) {
  const owner = s.records[rid], t = owner?.tools?.[index], p = t?.page;
  const input = (more ? '续读' : '回查') + '记录 ' + rid + ' 的结果 ' + (index+1) + '，第 ' + line + ' 行' + (more ? '起' : '');
  const tool = {name:'读取上下文', input, status:'已完成'};
  const fail = result => ({...tool, status:'失败', result});
  if (!p) return fail('没有这项已保存的日志结果。请核对记录和结果编号。');
  if (!more) {
    if (line < p.start || line > p.end) return fail('本次只保存了' + pageRange(p) + '。请选择已保存的行号。');
    return {...tool,result:t.result.split('\n')[line-p.start]};
  }
  if (p.end >= p.total) return fail('已读到末尾。');
  if (line !== p.end+1) return fail('应从第 ' + (p.end+1) + ' 行续读。');
  const source = p.source || resultKey(owner,index);
  const cache = s.remaining?.[source];
  if (!cache || cache.start > line || cache.start + cache.lines.length <= p.total)
    return fail('第 ' + line + '–' + p.total + ' 行的续读材料已不可用。请重新查询，已保存的内容仍可回查。');
  return {...tool,result:cache.lines.slice(line-cache.start).join('\n'),page:{start:line,end:p.total,total:p.total,source}};
}
function completeExampleActions(s, response) {
  const {source, point, actions, ownInput} = response.example;
  const results = [], reads = [];
  response.tools = [];
  delete response.example;
  for (const action of actions) {
    if (action.type === 'read') {
      const tool = readSavedLines(s,action);
      response.tools.push(tool);
      if (tool.status === '已完成') reads.push({tool, reply:results.length});
      results.push(tool.status === '失败' ? tool.result : '已' + tool.input + '。');
      continue;
    }
    const target = getB(s, action.target);
    if (!target) continue;
    const input = '分支「' + target.name + '」';
    if (action.type === 'query') {
      // The caller can see its request input. A different branch is read when
      // this simulated tool runs. Its pending reply must not extend the result.
      const path = target.id === source ? ownInput : [...target.path];
      if (!path) {
        response.tools.push({name:'查询分支上下文',input,result:'无法还原本轮输入，请重新查询。',status:'失败'});
        continue;
      }
      const tail = s.segments[path.at(-1)];
      if (tail && target.request?.sg === tail.id) {
        path[path.length - 1] = copyPrefix(s, tail);
      }
      const last = s.segments[path.at(-1)];
      const record = last && s.records[last.records.at(-1)];
      const result = record ? '共 ' + path.length + ' 段，最近一条记录为「' + record.body.slice(0,180) +
        (record.body.length > 180 ? '…' : '') + '」' : '当前上下文为空。';
      const omitted = target.id === source ? response.requestView.omitted : target.omitted;
      const origin = record && {branch:target.id, path, rid:record.id, tip:tailPoint(s, path), omitted};
      response.tools.push({name:'查询分支上下文',input,result,status:'已完成',origin});
      results.push(input + result);
    } else if (target.id === source) {
      results.push('发送分支消息时，请选择同一会话中的另一条分支。');
    } else {
      const item = newDraftMessage(action.body, {sender:source, actor:'Agent', sendPoint:point});
      enqueue(s, target, item);
      response.tools.push({name:'发送分支消息',input:input + ' · ' + action.body,result:'已投递',status:'已完成'});
      results.push('已向' + input + '发送「' + action.body + '」。');
    }
  }
  if (results.length) response.body = results.join('\n');
  if (reads.length) fitReadBatch(s,getB(s,source),response,reads,results);
}


function startResponse(s, b, sg, body, requestView = requestSnapshot(s, b), actions = []) {
  const mode = b.nextFault;
  b.nextFault = '';
  if (mode === 'before') {
    b.state = 'run';
    b.resume = false;
    b.request = { id: uid('req'), sg, body, requestView, actions, due: Date.now() + 2600, owner: viewer };
    scheduleRequest(s, b);
    save();
    return;
  }
  // A continuation after a summary has no new segment until its first output.
  if (!sg) {
    sg = segment(s, '继续上次工作', []);
    b.path.push(sg);
  }
  const rid = record(
    s,
    'agent',
    mode === 'tools' ? '正在读取列表实现和接口定义…' : '正在整理本分支的上下文…',
    { live: true, answer: body, requestView, initiator: b.id, owner: viewer, due: Date.now() + 4700 },
  );
  const self = mode === 'self' || mode === 'self-omit';
  if (actions.length && mode !== 'tools' && !self) {
    const ownInput = actions.some(a => a.type === 'query' && a.target === b.id)
      ? [...b.path.slice(0, -1), copyPrefix(s, s.segments[sg])] : undefined;
    s.records[rid].example = {source:b.id, point:sg + '/' + rid, actions, ownInput};
  }
  s.segments[sg].records.push(rid);
  b.active = rid;
  b.state = 'run';
  b.resume = false;
  if (mode === 'tools')
    s.records[rid].tools = [
      { name: '读取文件', input: 'src/views/ItemList.tsx', result: '已取得列表组件。', status: '已完成' },
      { name: '读取文件', input: 'src/api/pagination.ts', result: '等待读取结果…', status: '执行中' },
    ];
  if (self) {
    const r = s.records[rid], omit = mode === 'self-omit';
    r.body = r.answer = '已收到「' + s.segments[sg].title + '」的请求。' +
      (omit ? '将只留下本次响应的省略提示和出处。' : '下一轮将沿用摘要继续处理。');
    r.tools = [compressionTool(false, omit)];
    r.selfCompression = { replaced: false, omit };
    delete r.due;
  } else scheduleRecord(s.id, rid, 4700);
  if (s.records[rid].tools?.length) confirmToolInput(s, s.records[rid]);
  save();
}
// A normal return only confirms the initiating branch's input. An omitted
// result stays omitted. Newly produced results are not in this input.
function confirmToolInput(s, r) {
  const b = getB(s, r.initiator);
  if (!b || !r.requestView) return;
  delete b.pendingReadIds;
  b.usedToolRecords = r.requestView.items.filter(id => s.records[id].tools?.length);
}
function compressionTool(complete, omit = false) {
  return {
    name: '压缩上下文',
    input: (omit ? '主动省略' : '选中') + '本次响应 · 本批唯一调用，也是本次响应的最后一次调用',
    status: complete ? '已完成' : '执行中',
    result: complete ? (omit ? '省略记录' : '摘要') + '已替换原文，结果已写回原响应。' :
      (omit ? '等待直接替换…' : '正在生成摘要…'),
  };
}
function settleCompression(r) {
  if (r.selfCompression.replaced) {
    const t = r.tools[0] = compressionTool(true, r.selfCompression.omit);
    if (r.selfCompression.replacement) {
      t.replacement = r.selfCompression.replacement;
      t.result += '新记录 ' + t.replacement + '。';
    }
  } else {
    r.tools[0].status = '已中止';
    r.tools[0].result = (r.selfCompression.omit ? '主动省略' : '压缩') + '中止，原文未替换。';
  }
  delete r.selfCompression;
}
// Replacing the initiating branch's path and settling its original record are
// separate steps. Forks can still point at that record between the two steps.
function replaceResponse(s, b, r) {
  const last = b.path.at(-1);
  const sg = s.segments[last];
  if (sg.records.at(-1) !== r.id) return;
  const {omit} = r.selfCompression;
  rememberPath(s, b, omit);
  const refs = { branch: b.id, path: [...b.path], ids: [last], records: [r.id], omitted:b.omitted };
  const replacement = omit ? omissionRecord(s, refs) :
    record(s, 'summary', summarize(s, [last], '', new Set(refs.records)), { refs });
  const kept = sg.records.slice(0, -1);
  b.path.pop();
  if (kept.length) b.path.push(copyPrefix(s, sg, kept));
  b.path.push(segment(s, omit ? '主动省略' : '压缩摘要', [replacement]));
  r.selfCompression.replaced = true;
  r.selfCompression.replacement = replacement;
  r.tools[0].result = (omit ? '省略记录' : '摘要') + '已替换原文，等待写回工具结果…';
}
function scheduleRequest(s, b) {
  const req = b.request;
  if (timers.has(req.id)) return;
  const sid = s.id,
    bid = b.id;
  timers.set(
    req.id,
    setTimeout(
      () =>
        serialized(() => {
          timers.delete(req.id);
          const session = getS(sid),
            br = session && getB(session, bid);
          if (br?.request?.id !== req.id || br.request.owner !== viewer) return;
          br.request = null;
          const tail = session.segments[req.sg];
          if (tail) {
            // A search in any window may already point to the input alone.
            tail.beforeResponse = copyPrefix(session, tail);
          }
          startResponse(session, br, req.sg, req.body, req.requestView, req.actions);
          refresh();
        }),
      Math.max(10, req.due - Date.now()),
    ),
  );
}
function scheduleRecord(sid, rid, ms) {
  if (timers.has(rid)) return;
  timers.set(
    rid,
    setTimeout(
      () =>
        serialized(() => {
          const session = getS(sid);
          if (session && session.records[rid]?.owner === viewer) finishResponse(session, rid);
          timers.delete(rid);
        }),
      Math.max(10, ms),
    ),
  );
}
function adoptTimers() {
  for (const s of db.sessions) {
    for (const r of Object.values(s.records))
      if (r.live && !r.selfCompression && r.owner === viewer) scheduleRecord(s.id, r.id, r.due - Date.now());
    for (const b of s.branches) {
      if (b.request?.owner === viewer) scheduleRequest(s, b);
      for (const j of b.pending) if (j.phase === 'generating' && j.owner === viewer) scheduleSummary(s, b, j);
    }
  }
}
// Tool order is fixed within a record. A branch or request stores only keys,
// so replacing one result in a request never edits the shared original.
function resultKey(r, i) {
  return r.id + '/' + i;
}
// Treat these lists as immutable. Past inputs and origins may share one list
// even if the next request uses different results on exactly the same path.
function omittedOn(s, path, omitted) {
  if (!omitted?.length) return [];
  const present = new Set(path.flatMap(id => s.segments[id].records));
  return omitted.filter(key => present.has(key.split('/')[0]));
}
function pageRange(page) {
  return '第 ' + page.start + (page.end === page.start ? '' : '–' + page.end) + ' 行';
}
function resultHint(r, i) {
  const t = r.tools[i], p = t.page;
  const range = p ? pageRange(p) : '本次返回的正文';
  const next = p && p.end < p.total ? '从第 ' + (p.end + 1) + ' 行续读。' : '';
  return r.id + ' · 结果 ' + (i + 1) + ' · ' + t.status + '。' + range + '已省略，可按记录和结果编号回查。' + next;
}
function inputTools(r, omitted) {
  if (!omitted?.length) return r.tools;
  return r.tools.map((t, i) => omitted.includes(resultKey(r,i)) ? {...t, result:resultHint(r,i)} : t);
}
// Synthetic space after instructions and output reservations, not provider tokens.
function demoUnits(r, omitted) {
  return 12 + r.body.length + (r.tools ? JSON.stringify(inputTools(r,omitted)).length : 0);
}
function demoLimits(b) {
  const size = example === 'auto-compress' ? 640 : example === 'tool-results' ? 7360 : 32768;
  const task = size * (b.model === 'm2' ? 2 : 1);
  return { task, summary: task };
}
function omitUsedResults(s, b, {task,summary} = demoLimits(b), returningTools = false) {
  const used = new Set(b.usedToolRecords);
  const limit = Math.min(...[task,summary].filter(Number.isFinite));
  if (!used.size || !Number.isFinite(limit)) return;
  let size = b.continuing || returningTools ? 0 : b.queue.reduce((n,q) => n + demoUnits(q), 0);
  if (Number.isFinite(task) && size > task) return;
  const records = b.path.flatMap(id => s.segments[id].records).map(id => s.records[id]);
  for (const r of records) size += demoUnits(r,b.omitted);
  for (const r of records) {
    if (!used.has(r.id) || r.live || r.interrupted) continue;
    for (const [i,t] of (r.tools || []).entries()) {
      if (size * 10 < limit * 9) return;
      const key = resultKey(r,i);
      if (b.omitted?.includes(key) || t.status !== '已完成' || !t.result ||
        !(t.page || ['读取文件','检索历史','查询分支上下文'].includes(t.name))) continue;
      const saving = JSON.stringify(t.result).length - JSON.stringify(resultHint(r,i)).length;
      if (saving <= 0) continue;
      b.omitted = [...(b.omitted || []), key];
      size -= saving;
    }
  }
}
// First make room for one line per read, including single-line lookups.
// Only then fall back to a notice for a call that still cannot fit.
function fitReadBatch(s,b,r,reads,results) {
  const limits = demoLimits(b);
  omitUsedResults(s,b,limits,true);
  let history = 0;
  for (const id of b.path.flatMap(k => s.segments[k].records))
    if (id !== r.id) history += demoUnits(s.records[id],b.omitted);
  const available = Math.min(...[limits.task,limits.summary].filter(Number.isFinite)) - history;
  reads.reverse();
  for (const {tool:t} of reads) {
    if (demoUnits(r) <= available) break;
    if (!t.page) continue;
    const lines = t.result.split('\n');
    const extra = demoUnits(r) - available;
    let freed = 0;
    while (lines.length > 1 && freed < extra)
      freed += JSON.stringify(lines.pop()).length; // Quotes have the same cost as the escaped newline.
    t.page.end = t.page.start + lines.length - 1;
    t.result = lines.join('\n');
  }
  for (const {tool:t,reply} of reads) {
    if (demoUnits(r) <= available) break;
    const page = t.page;
    t.status = '未返回';
    t.result = page ? '空间不足，第 ' + page.start + '–' + page.total + ' 行未返回，仍从第 ' + page.start + ' 行续读。'
      : '空间不足，未返回该行。请整理上下文后回查。';
    delete t.page;
    results[reply] = t.result;
    r.body = results.join('\n');
  }
  if (Number.isFinite(limits.task) && history + demoUnits(r) > limits.task) {
    b.state = 'stop';
    b.resume = true;
    b.fault = '下一轮空间不足，已保留原文。未返回的请求为' +
      r.tools.filter(t => t.status === '未返回').map(t => t.input).join('、');
  }
}
function autoPlan(s, b, {task, summary} = demoLimits(b)) {
  const known = [task, summary].filter(Number.isFinite);
  if (!known.length) return;
  const pending = b.continuing ? 0 : b.queue.reduce((n, q) => n + demoUnits(q), 0);
  if (Number.isFinite(task) && pending > task)
    return { error: '排队消息本身已超出容量，请取消过长的消息或切换模型' };
  const rows = b.path.flatMap(id => s.segments[id].records.map((rid, i) =>
    ({ id, end: i + 1, r: s.records[rid] })));
  const history = rows.reduce((n, row) => n + demoUnits(row.r,b.omitted), 0);
  const total = history + pending;
  // Pending input will be part of future history. Count its size for both
  // thresholds, but never send it to the current summary call.
  const smaller = Math.min(...known);
  if (total * 10 < smaller * 9) return;

  // Protect unprocessed input, including after an interrupted first response.
  let eligible = rows.length;
  while (eligible && ['user', 'branch'].includes(rows[eligible - 1].r.role)) eligible--;
  const used = new Set(b.usedToolRecords);
  const unseen = rows.findIndex(({r}) => b.pendingReadIds?.includes(r.id) || (r.tools?.length && !used.has(r.id)));
  if (unseen >= 0) eligible = Math.min(eligible, unseen);
  if (!eligible || (eligible === 1 && isReplacement(rows[0].r))) {
    if (Number.isFinite(task) && total > task) return { error: '没有可压缩的旧记录，本次输入超出容量' };
    return;
  }
  if (Number.isFinite(summary) && history > summary) return { error: '自动压缩所需的完整对话超出摘要容量' };
  // A previous summary gives a better lower estimate than a fixed fraction
  // when it already takes up much of a small window.
  const prior = rows[0].r;
  const estimate = Math.max(Math.ceil(smaller / 20),
    prior.role === 'summary' ? demoUnits(prior) : 0);
  const target = Math.floor(smaller * 7 / 10) - pending;
  let removed = 0;
  for (let i = 0; i < eligible; i++) {
    const row = rows[i];
    removed += demoUnits(row.r,b.omitted);
    if (i === 0 && isReplacement(row.r)) continue;
    if (history - removed + estimate <= target || i === eligible - 1) {
      return { limit: task, total, ids: b.path.slice(0, b.path.indexOf(row.id) + 1), endCount: row.end };
    }
  }
}
function capacityFailure(b, message) {
  pauseBranch(b);
  b.fault = message;
}
function prepareAuto(s, b) {
  omitUsedResults(s, b);
  const plan = autoPlan(s, b);
  if (!plan) return false;
  if (plan.error) capacityFailure(b, plan.error);
  else {
    const j = { id: uid('j'), type: 'compress', automatic: true, model: b.model, tip: tailPoint(s, b.path),
      ids: plan.ids, endCount: plan.endCount, path: [...b.path], delay: 2200 };
    b.pending.push(j);
    generateSummary(s, b, j);
  }
  return true;
}
function finishAuto(s, b, j) {
  removeJob(b, j);
  // Messages can arrive or be cancelled while the summary is being generated.
  const needed = b.continuing || b.queue.length;
  if (!needed || s.archived || b.state !== 'idle' || b.queuePaused) return;
  if (b.model !== j.model || tailPoint(s, b.path) !== j.tip || selectionIndex(b, j.ids) !== 0 ||
      b.pending.some(other => other.type === 'compress')) return processQueue(s, b);
  const plan = autoPlan(s, b);
  if (plan?.error) return capacityFailure(b, plan.error);
  if (plan) {
    // Keep the original range even if the queue grew. Check the actual saving
    // before changing the path or adding an entry to compression history.
    const ids = j.ids.flatMap(id => s.segments[id].records);
    ids.length -= s.segments[j.ids.at(-1)].records.length - j.endCount;
    const removed = ids.reduce((n, id) => n + demoUnits(s.records[id],b.omitted), 0);
    let body;
    try {
      body = summarize(s, j.ids, '', new Set(ids));
    } catch {
      return capacityFailure(b, '自动摘要生成失败，已保留原文和队列');
    }
    if (!body?.trim()) return capacityFailure(b, '自动摘要为空，已保留原文和队列');
    const cost = demoUnits({ body });
    if (cost >= removed) return capacityFailure(b, '自动压缩未能腾出空间，已保留原文');
    if (Number.isFinite(plan.limit) && plan.total - removed + cost > plan.limit)
      return capacityFailure(b, '自动压缩后空间仍不足，已保留原文和队列');
    applyJob(s, b, j, body);
  }
  processQueue(s, b, true);
}
function processQueue(s, b, checked = false) {
  if (
    s.archived ||
    b.request ||
    b.state !== 'idle' ||
    b.queuePaused ||
    (!b.queue.length && !b.continuing) ||
    b.active ||
    b.pending.some((j) => j.type === 'compress')
  )
    return;
  delete b.fault;
  if (!checked && prepareAuto(s, b)) return;
  if (b.continuing) {
    delete b.continuing;
    return resumeResponse(s, b);
  }
  const batch = b.queue.splice(0);
  const rs = batch.map((q) =>
    record(s, q.sender ? 'branch' : 'user', q.body, {
      sender: q.sender,
      actor: q.actor,
      refs: q.refs,
      sendPoint: q.sendPoint,
      skill: q.skill,
      mentions: q.mentions,
    }),
  );
  const sg = segment(s, batch[0].body.slice(0, 21), rs);
  b.path.push(sg);
  batch.forEach((q, i) => {
    if (q.sender) {
      s.records[rs[i]].receivePoint = sg + '/' + rs[i];
      const item = s.transfers.find((t) => t.queue === q.id);
      if (item) {
        item.record = rs[i];
        item.receivedWith = b.omitted || [];
        delete item.queue;
      }
    }
  });
  const actions = exampleActions(s, rs);
  // Keep unhandled log requests with the initiating branch, never the shared response.
  const reads = actions.filter(a => a.type === 'read').map(a => a.message);
  if (reads.length) b.pendingReadIds = reads;
  else delete b.pendingReadIds;
  if (b.nextFault && !['before', 'tools', 'self', 'self-omit'].includes(b.nextFault)) {
    b.fault = b.nextFault;
    b.nextFault = '';
    b.state = 'stop';
    b.resume = true;
    return;
  }
  startResponse(
    s,
    b,
    sg,
    '已在「' +
      b.name +
      '」收到' +
      (batch.length > 1 ? '这 ' + batch.length + ' 条消息' : '这条消息') +
      '。本轮沿用当前分支的上下文。',
    requestSnapshot(s, b),
    actions,
  );
}
function finishResponse(s, rid) {
  const r = s.records[rid];
  if (!r?.live) return;
  if (r.selfCompression) {
    if (!r.selfCompression.replaced) return;
    settleCompression(r);
  }
  r.body = r.answer;
  confirmToolInput(s, r);
  if (r.example) completeExampleActions(s, r);
  if (r.tools) {
    const t = r.tools.find((x) => x.status === '执行中');
    if (t) {
      t.status = '失败';
      t.result = '文件不存在 · ENOENT';
      r.body = '列表组件已读取，分页定义文件未找到。已保留同组两项结果。';
    }
  }
  delete r.answer;
  r.live = false;
  timers.delete(rid);
  releaseResponse(s, rid, true);
  save();
  refresh();
}
function releaseResponse(s, rid, dispatch) {
  const group = s.branches.filter((b) => b.active === rid);
  group.forEach((b) => {
    b.active = null;
    if (b.state !== 'stop') b.state = 'idle';
    if (!dispatch) b.resume = b.id === s.records[rid].initiator;
  });
  if (!dispatch) return;
  // Sends may be waiting for an old, shared response outside the active path.
  for (const b of s.branches) {
    if (b.pending.some(j => j.phase === 'waiting')) advanceJobs(s, b);
  }
  group.forEach((b) => processQueue(s, b));
}
function pauseBranch(b) {
  b.state = 'stop';
  delete b.continuing;
  b.resume = Boolean(b.request) || b.resume;
  b.pending = [];
  b.request = null;
}
function interruptInitiatedResponse(s, b) {
  const r = s.records[b.active];
  if (r?.live && r.initiator === b.id) {
    b.resume = true;
    interruptRecord(s, r);
  }
}
function stopBranch(s, b) {
  pauseBranch(b);
  interruptInitiatedResponse(s, b);
}
// Stop every participant before releasing any shared response. Otherwise a waiter
// could apply a pending summary or start its next task halfway through deletion.
function stopSession(s) {
  for (const b of s.branches)
    if (b.active || b.request || b.pending.length) pauseBranch(b);
  for (const b of s.branches) interruptInitiatedResponse(s, b);
}
function continueBranch(s, b) {
  b.queuePaused = false;
  b.state = 'idle';
  b.continuing = true;
  processQueue(s, b);
}
function resumeResponse(s, b) {
  const old = s.segments[b.path.at(-1)],
    extend = old && b.origin?.path.at(-1) !== old.id && !isReplacement(s.records[old.records[0]]);
  const sg = extend ? copyPrefix(s, old) : null;
  if (extend) b.path[b.path.length - 1] = sg;
  const input = requestSnapshot(s, b);
  const pending = (b.pendingReadIds || []).filter(id => input.items.includes(id));
  startResponse(s, b, sg, '已沿用中断前的上下文继续。本次演示未重放历史工具调用。', input, exampleActions(s, pending));
}
const hasLive = (s, ids) => ids.some((id) => s.segments[id].records.some((r) => s.records[r].live));
function selectionIndex(b, ids) {
  const start = b.path.indexOf(ids[0]);
  return start >= 0 && ids.every((id, i) => b.path[start + i] === id) ? start : -1;
}
// Only the last segment can grow while a selection is open. Freeze its membership,
// not the contents of a live record already selected.
function pinSendSelection(s, b, j, tailRecords) {
  const tail = j.path.at(-1);
  const sg = s.segments[tail];
  if (tail !== b.request?.sg && sg.records.length === tailRecords.length) return;
  const frozen = copyPrefix(s, sg, tailRecords);
  j.path[j.path.length - 1] = frozen;
  if (j.ids.at(-1) === tail) j.ids[j.ids.length - 1] = frozen;
}
function invalidSelection(j) {
  j.phase = 'invalid';
  j.error = '选区已失效，请重新选择或取消。';
}
function removeJob(b, j) {
  b.pending = b.pending.filter(item => item !== j);
}
function applyJob(s, b, j, automaticBody) {
  const refs = { branch: b.id, path: [...j.path], ids: [...j.ids],
    omitted: j.type === 'compress' ? b.omitted : j.omitted };
  if (j.type === 'compress') {
    const start = selectionIndex(b, j.ids);
    if (start < 0) return invalidSelection(j);
    if (!j.omit && j.fail) {
      j.phase = 'failed';
      j.error = '示例模型输入容量不足';
      return;
    }
    const last = s.segments[j.ids.at(-1)];
    if (!j.endCount || j.endCount > last.records.length) return invalidSelection(j);
    const keep = last.records.slice(j.endCount);
    if (keep.length) {
      refs.records = j.ids.flatMap(id => s.segments[id].records);
      refs.records.length -= keep.length;
    }
    const rid = j.omit ? omissionRecord(s, refs) : record(s, 'summary',
      automaticBody ?? summarize(s, j.ids, j.focus, refs.records && new Set(refs.records)),
      { refs, focus: j.focus, automatic: j.automatic });
    rememberPath(s, b, j.omit);
    const after = b.path.slice(start + j.ids.length).map(id => {
      const sg = s.segments[id];
      return segment(s, sg.title, [...sg.records]);
    });
    if (keep.length) after.unshift(segment(s, '后续响应', keep));
    b.path = [...b.path.slice(0, start), segment(s, j.omit ? '主动省略' : '压缩摘要', [rid]), ...after];
    b.omitted = omittedOn(s,b.path,b.omitted);
    removeJob(b, j);
  } else {
    removeJob(b, j);
    const target = getB(s, j.target);
    if (target) enqueue(s, target,
      newDraftMessage(summarize(s, j.ids, j.focus), { sender:b.id, refs, sendPoint:j.point, sentWith:j.sentWith }));
  }
  j.phase = 'complete';
}
function generateSummary(s, b, j) {
  if (!j.delay) return applyJob(s, b, j);
  j.phase = 'generating';
  j.due = Date.now() + j.delay;
  j.owner = viewer;
  scheduleSummary(s, b, j);
}
function advanceJobs(s, b) {
  // Sending a summary does not wait for unrelated work or block compression.
  for (const j of [...b.pending]) {
    if (j.type === 'summary' && j.phase === 'waiting' && !hasLive(s, j.ids))
      generateSummary(s, b, j);
  }
  for (const j of [...b.pending]) {
    if (j.type !== 'compress') continue;
    if (j.error || j.phase === 'generating') break;
    if (b.active || b.request) {
      j.phase = 'waiting';
      break;
    }
    if (selectionIndex(b, j.ids) < 0) return invalidSelection(j);
    // Capture the whole current path only when this job reaches the front.
    j.path = [...b.path];
    if (j.omit) applyJob(s, b, j);
    else generateSummary(s, b, j);
    if (j.phase !== 'complete') break;
  }
}
function resolveJob(s, b, j, retry) {
  if (!j?.error) return;
  if (retry) {
    if (j.phase === 'invalid') return;
    j.fail = false;
    delete j.error;
    j.phase = 'queued';
  } else removeJob(b, j);
  advanceJobs(s, b);
  processQueue(s, b);
  save();
}
const jobTimers = new Set();
function scheduleSummary(s, b, j) {
  if (jobTimers.has(j.id)) return;
  jobTimers.add(j.id);
  const sid = s.id,
    bid = b.id,
    jid = j.id;
  setTimeout(
    () =>
      serialized(() => {
        jobTimers.delete(jid);
        const session = getS(sid),
          branch = session && getB(session, bid),
          job = branch?.pending.find((x) => x.id === jid);
        if (!job || job.owner !== viewer) return;
        if (job.phase !== 'generating') return;
        if (job.automatic) finishAuto(session, branch, job);
        else {
          applyJob(session, branch, job);
          advanceJobs(session, branch);
          if (job.type === 'compress') processQueue(session, branch);
        }
        save();
        refresh();
      }),
    Math.max(10, j.due - Date.now()),
  );
}
function runJob(s, b, j, tailRecords, reselect) {
  j.owner = viewer;
  if (j.type === 'summary') {
    pinSendSelection(s, b, j, tailRecords || s.segments[j.path.at(-1)].records);
    j.phase = 'waiting';
  } else {
    j.endCount = s.segments[j.ids.at(-1)].records.length;
    j.phase = 'queued';
  }
  if (reselect) {
    const index = b.pending.findIndex(item => item.id === reselect && item.phase === 'invalid');
    if (index < 0) return false;
    b.pending[index] = j;
  } else b.pending.push(j);
  // Only an accepted manual compression supersedes an automatic job.
  if (j.type === 'compress') b.pending = b.pending.filter(item => !item.automatic);
  advanceJobs(s, b);
  if (j.type === 'compress') processQueue(s, b);
  save();
  return true;
}
window.addEventListener('pagehide', () => {
  syncDemo();
  const other = onlineViewers().find((x) => x !== viewer);
  for (const s of db.sessions) {
    for (const r of Object.values(s.records))
      if (r.live && r.owner === viewer) {
        if (other) r.owner = other;
        else interruptRecord(s, r, true);
      }
    for (const b of s.branches) {
      if (b.request?.owner === viewer) {
        if (other) b.request.owner = other;
        else {
          b.request = null;
          b.resume = true;
          b.state = 'idle';
        }
      }
      b.pending = b.pending.filter((j) => {
        if (j.owner !== viewer) return true;
        if (other) {
          j.owner = other;
          return true;
        }
        return false;
      });
      if (!b.pending.some(j => j.type === 'compress')) delete b.continuing;
    }
  }
  save();
  clearInterval(pulse);
  try {
    localStorage.removeItem(presence + viewer);
  } catch {}
});
