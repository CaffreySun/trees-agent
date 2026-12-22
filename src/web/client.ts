import type { Attachment } from '../core/index.ts'
import type { Accepted, CommandBody, Snapshot } from '../protocol/index.ts'

type Target = string | { id: string; grant?: string } | { scope: 'global'; grant: string }

const key = 'trees.tab-access'
const browserKey = 'trees.browser'
let access = ''
let browser = ''
export class Fault extends Error {
  readonly status: number
  constructor(code: string, status = 0) {
    super(code)
    this.status = status
  }
}
export function expired(e: unknown) {
  return e instanceof Fault && e.message === 'access_denied'
}
export function uncertain(e: unknown) {
  return e instanceof Fault && (!e.status || e.status >= 500)
}
export function browserLogin() {
  return !!browser && !access
}
function leave() {
  sessionStorage.removeItem(key)
  sessionStorage.removeItem('trees.location')
  location.replace('/')
}
function storedProof() {
  const value = localStorage.getItem(browserKey) ?? ''
  return /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(value) ? value : ''
}
window.addEventListener('storage', (event) => {
  if (event.key === browserKey && event.newValue === null && browserLogin()) leave()
})
export async function disconnect() {
  await request('', '/logout', { confirmed: true })
  if (browserLogin()) localStorage.removeItem(browserKey)
  leave()
}
export async function pair(code?: string) {
  const fragment = new URLSearchParams(location.hash.slice(1))
  const ticket = code?.trim().split('#pair=').at(-1) ?? fragment.get('pair')
  if (location.hash || location.search) history.replaceState(null, '', location.pathname)
  sessionStorage.removeItem('trees.current-access')
  if (!ticket) {
    browser = storedProof()
    access = sessionStorage.getItem(key) ?? ''
    return
  }
  // Two launch links can open concurrently in a new browser profile. Finish
  // persisting the first login before the next tab chooses its origin proof.
  const exchange = () => signIn(ticket, !!code)
  if (navigator.locks) return navigator.locks.request('trees:browser-login', exchange)
  return exchange()
}
async function signIn(ticket: string, manual: boolean) {
  const previous = storedProof()
  browser = previous || crypto.randomUUID()
  access = ''
  try {
    const data = await request<{ token?: string }>('', '/pair', { ticket })
    if (data.token) {
      // Standalone foreground services have no background login store.
      access = data.token
      sessionStorage.setItem(key, access)
    } else {
      sessionStorage.removeItem(key)
      localStorage.setItem(browserKey, browser)
    }
  } catch (error) {
    browser = previous
    // An old bookmark may contain an already consumed ticket. Only the
    // authenticated directory request can establish whether we're still signed in.
    if (manual || !previous || (!expired(error) && !uncertain(error))) throw error
  }
}
function target(workspace: Target) {
  const global = typeof workspace !== 'string' && 'scope' in workspace
  const id = typeof workspace === 'string' ? workspace : global ? undefined : workspace.id
  return {
    global,
    headers: {
      ...(access
        ? { Authorization: 'Bearer ' + access }
        : browser
          ? { 'X-Trees-Browser': browser }
          : {}),
      ...(id ? { 'X-Trees-Workspace': id } : {}),
      ...(typeof workspace !== 'string' && workspace.grant ? { 'X-Trees-Grant': workspace.grant } : {}),
    },
  }
}
async function call(
  workspace: Target,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  method?: string,
) {
  let response: Response
  try {
    const { global, headers } = target(workspace)
    response = await fetch((global ? '/v1/global' : '/v1') + path, {
      mode: 'same-origin',
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive: path === '/workspaces/location',
      redirect: 'error',
      cache: 'no-store',
      signal,
    })
  } catch {
    signal?.throwIfAborted()
    throw new Fault('offline')
  }
  if (!response.ok) {
    const problem = await response.json().catch(() => ({ code: 'network_error' }))
    throw new Fault(problem.code ?? 'network_error', response.status)
  }
  return response
}
export async function uploadAttachment(space: Target, file: File): Promise<Attachment> {
  let response: Response
  const { global, headers } = target(space)
  const query = new URLSearchParams({
    name: file.name || '附件',
    mime: file.type || 'application/octet-stream',
  })
  try {
    response = await fetch((global ? '/v1/global' : '/v1') + '/attachments?' + query, {
      mode: 'same-origin',
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/octet-stream',
      },
      body: file,
      redirect: 'error',
      cache: 'no-store',
    })
  } catch {
    throw new Fault('offline')
  }
  if (!response.ok) {
    const problem = await response.json().catch(() => ({ code: 'network_error' }))
    throw new Fault(problem.code ?? 'network_error', response.status)
  }
  try {
    return (await response.json()) as Attachment
  } catch {
    throw new Fault('incomplete_reply')
  }
}
export async function attachmentBlob(space: Target, id: string): Promise<Blob> {
  const response = await call(
    space,
    '/attachments/' + encodeURIComponent(id),
    undefined,
    undefined,
    'GET',
  )
  try {
    return await response.blob()
  } catch {
    throw new Fault('incomplete_reply')
  }
}
export async function request<T>(
  workspace: Target,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  method?: string,
): Promise<T> {
  const response = await call(workspace, path, body, signal, method)
  try {
    return (await response.json()) as T
  } catch {
    throw new Fault('incomplete_reply')
  }
}
export function sessionPath(id: string) {
  return '/sessions/' + encodeURIComponent(id)
}
export const command = (
  space: Target,
  s: Snapshot,
  body: CommandBody,
  operationId = crypto.randomUUID() as string,
  epoch?: string,
) =>
  request<Accepted>(space, sessionPath(s.sessionId) + '/commands', {
    sessionId: s.sessionId,
    epoch: epoch ?? s.epoch,
    operationId,
    modelGuard:
      body.kind === 'send'
        ? s.branches.find((b) => b.id === body.to)?.actions.find((a) => a.kind === 'model')?.guard
        : undefined,
    body,
  })
export async function events<T>(
  workspace: string,
  path: string,
  signal: AbortSignal,
  accept: (frame: T) => void,
) {
  const res = await call(workspace, path, undefined, signal)
  if (!res.body) throw new Fault('offline')
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let carry = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) throw new Fault('offline')
      const lines = (carry + value).split('\n')
      carry = lines.pop() ?? ''
      for (const line of lines) if (line.startsWith('data:')) accept(JSON.parse(line.slice(5)))
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}
export const codeText: Record<string, string> = {
  protected_path: '此路径受保护，无法通过文件工具访问。',
  linked_file: '该文件有多个硬链接，无法确认访问范围。',
  read_only: '项目为只读模式，无法修改文件或项目设置。',
  unsafe_control_file: '项目指令、技能和设置必须使用独立文件，请核对目录和链接。',
  unsafe_data_directory: '数据目录已变更或包含链接，请核对实际路径并重启。',
  unsafe_data_permissions: '请使用当前用户独占写权限的数据目录。',
  unsafe_database_file: '数据文件或其日志有异常链接，请检查本机数据目录。',
  data_in_workspace: '项目与 Trees 数据目录不能互相包含。请选择具体的项目文件夹，例如 ~/Projects/demo。',
  access_denied: '当前浏览器还没有登录，或登录已过期。',
  offline: '连接中断，只能查看已加载的内容。',
  not_found: '没有找到对应记录，请刷新后核对。',
  wrong_session: '当前会话已切换，请重新选择。',
  incomplete_reply: '回复未收完整，正在核对结果。',
  unknown_model: '当前模型未配置，请选择可用连接。',
  local_unavailable: '本机服务没有响应，请确认服务已启动，也可以手动填写模型标识。',
  catalog_unavailable: '无法读取模型列表。请检查地址和服务状态，或手动填写模型标识。',
  invalid_model_list: '模型列表过大或格式错误，请手动填写模型标识。',
  probe_timeout: '30 秒内没有收到完整回复，请核对服务或降低思考等级。',
  probe_empty: '服务没有返回文字。请核对模型是否支持对话。',
  invalid_keyless: '免密仅用于本机回环地址，不能同时提供密钥。',
  credential_in_profile: '密钥出现在公开字段中，请核对服务地址、名称和模型标识。',
  invalid_credential: '密钥格式有误，请去掉空格和换行。',
  invalid_connection: '请检查连接名称、模型标识和思考协议。',
  credential_scope: '同一密钥只能绑定到原服务的完整地址。',
  invalid_preset: '模型不在当前服务目录中，或服务地址与预设不一致。',
  unsupported_thinking: '此模型不支持所选思考等级，请重新选择。',
  no_credentials: '连接缺少密钥，请在设置中补充。',
  connection_exists: '这个连接名已被使用，请换一个名称。',
  invalid_endpoint: '服务地址须为 HTTPS 或本机回环地址。',
  invalid_limit: '容量应为正整数，输出预留须小于上下文窗口。',
  temporary_connection: '临时连接不能保存为默认模型。',
  model_changed: '模型或思考等级已在另一窗口改变。消息未发送，请核对后再发送。',
  model_target_changed: '模型服务已变化或旧目标未记录，请先切换模型并核对服务地址。',
  settings_too_large: '设置将超过 1 MiB。原配置已保留，可尝试使用临时连接。',
  settings_changed: '配置已改变，请重新核对。',
  missing_skill: '找不到所选技能，请移除或选择其他技能。',
  missing_path: '所选路径已不存在，请重新选择。',
  missing_attachment: '附件已不存在，请移除后重新添加。',
  invalid_attachment: '附件信息有误，请重新添加。',
  attachment_too_large: '附件超过 16 MiB，请选择较小的文件。',
  corrupt_attachment: '附件内容已损坏，请重新添加。',
  empty_message: '请输入消息或添加附件。',
  attachment_uploading: '正在上传附件，请稍候。',
  attachment_failed: '有附件上传失败，请重试或移除后再发送。',
  unsupported_file: '文件格式或大小不受支持。',
  revision_conflict: '另一窗口修改了设置，请核对后再试。',
  page_expired: '续读材料已失效，请回到工具记录查看已返回的片段。',
  stale_action: '当前操作已过期，请核对最新状态后再试。',
  stale_epoch: '服务已重启，请重新核对操作对象。',
  stale_range: '原选区已被替换，请回到当前路径重新选择。',
  stale_point: '找不到原来的记录位置，请返回后重新选择。',
  stale_delivery: '消息状态已经改变，请核对队列。',
  impact_changed: '影响范围已改变，请重新查看后确认。',
  creation_failed: '会话创建失败，已保留名称和首条任务。请核对后重新创建。',
  creation_pending: '会话仍在创建，请稍后按原请求核对。',
  missing_session_data: '找不到会话数据，已停止打开。请检查数据目录和备份。',
  session_busy: '另一个服务正在使用这个会话。',
  missing_session: '会话已删除或不在当前工作区。',
  archived: '已归档，只能查看。',
  invalid_workspace: '请输入本机项目的绝对路径，或以 ~/ 开头的路径。',
  stale_project_preview: '项目已在别处打开、关闭或变更权限。请关闭此对话框，再次添加并核对权限。',
  picker_busy: '已有文件夹选择窗口，请先完成或取消上一次选择。',
  picker_unavailable: '没有打开系统选择窗口，请改为输入项目路径。',
  workspace_changed: '目录身份已变更。请关闭旧项目，再核对实际路径后打开。',
  overlapping_workspace: '此目录与已打开的项目互相包含。请先关闭重叠的项目。',
  terminal_required: '终端已锁定此目录或与它重叠的项目。请在终端打开锁定的项目，或明确调整其只读权限。',
  stale_grant: '项目权限已经改变，请核对当前项目与权限后再操作。',
  stale_approval: '此命令已处理、取消或过期，无需再确认。',
  workspace_busy: '项目还有任务运行中。请等待任务结束或先暂停，再提高权限。',
  invalid_recent: '最近项目记录无法读取，请核对数据目录中的 recent.json。',
  trust_not_revoked:
    '项目已关闭，但未能清除保存的信任。请检查数据目录的 recent.json，移除最近记录后再重启。',
  missing_workspace: '没有找到该目录，请核对路径。',
  invalid_appearance: '请核对字体名称与字号。',
  invalid_request: '输入不完整或格式不正确。',
  invalid_name: '名称需要 1 至 200 个字符。',
  queue_overflow: '排队内容超过单次输入预算。',
  queue_changed: '队列已经变化，请重新核对。',
  user_stop: '已停止，排队顺序保留。',
  capacity_exceeded: '当前输入超过容量，请整理上下文或切换模型。',
  no_savings: '自动摘要没有节约空间，原文已保留。',
  material_too_large: '完整材料超过模型容量，请缩小范围或改用更大窗口的模型。',
  summary_failed: '摘要生成失败，原文已保留。',
  summary_too_large: '摘要所需材料超过模型窗口，原文已保留。',
  call_limit: '本会话调用次数已用完。',
  repeated_tool_failure: '同一操作连续 3 次返回相同错误，已暂停此分支。可以补充要求或点「继续」接着做。',
  repeated_send: '连续 3 次向同一分支发送相同消息，已暂停这个分支。已发送的消息仍然保留。',
  unauthorized: '模型服务拒绝了凭据，请检查密钥。',
  provider_context_limit: '模型服务报告超出窗口，请整理上下文或更换模型。',
  provider_timeout: '模型连接长时间没有返回数据，请检查服务后继续。',
  provider_too_large: '模型返回的数据量超过限制，已保留收到的内容。请减少输出或检查服务。',
  provider_failed: '模型服务请求失败，请检查连接。',
  provider_busy: '模型服务暂时不可用，请稍后继续。',
  provider_quota: '模型服务的可用额度不足，请检查账户或切换连接。',
  model_unavailable: '模型不可用，请检查服务地址和模型名称。',
  output_limit:
    '已达到输出上限，推理也会占用输出额度。请降低推理等级，或在「编辑模型 → 模型容量」调高输出预留后继续。',
  incomplete_stream: '模型连接中断，已保留收到的内容。',
  execution_failed: '本轮未能完成，请核对记录。',
  rate_limited: '模型服务正在限流。',
  invalid_retry: '请检查重试次数和间隔，均须为范围内的整数。',
  storage_interrupted: '保存中断，请核对已写入的记录。',
  untrusted_workspace: '该工作区尚未授权。',
  too_large: '请求过大，请缩短正文。',
  process_exit: '上次服务退出时这项工作尚未结束。',
  session_missing: '当前会话不可用。',
  no_receipt: '尚未查到受理凭据，请先核对历史和队列。',
  internal_error: '服务未能完成操作，请核对最新状态。',
}
export function describe(error: unknown) {
  const code = error instanceof Error ? error.message : String(error)
  return codeText[code] ?? '操作未完成（' + code + '）'
}
