import type { Message } from '../types.ts'

// Every error code the workbench can show. The server sends codes; the active
// language decides the sentence. CLI-only hints live in the `cli` namespace.
const en = {
  'error.protected_path': 'This path is protected and can’t be accessed by file tools.',
  'error.linked_file': 'This file has multiple hard links, so its scope can’t be verified.',
  'error.read_only': 'The project is read-only. Files and project settings can’t be changed.',
  'error.unsafe_control_file':
    'Project instructions, skills and settings must be separate files. Check the path and links.',
  'error.unsafe_data_directory':
    'The data directory changed or contains links. Check the real path and restart.',
  'error.unsafe_data_permissions': 'Use a data directory writable only by the current user.',
  'error.unsafe_database_file':
    'A data file or its journal has an unexpected link. Check the local data directory.',
  'error.data_in_workspace':
    'The project and the Trees data directory can’t contain each other. Choose a project folder such as ~/Projects/demo.',
  'error.access_denied': 'This browser isn’t signed in, or the sign-in expired.',
  'error.offline': 'Connection lost. You can only view what has already loaded.',
  'error.not_found': 'Record not found. Refresh and check again.',
  'error.wrong_session': 'This session changed. Select it again.',
  'error.incomplete_reply': 'The reply didn’t arrive in full. Checking the result.',
  'error.unknown_model': 'The current model isn’t configured. Choose an available connection.',
  'error.local_unavailable':
    'The local service didn’t respond. Check that it’s running, or enter the model ID manually.',
  'error.catalog_unavailable':
    'Couldn’t read the model list. Check the address and service, or enter the model ID manually.',
  'error.invalid_model_list': 'The model list is too large or malformed. Enter the model ID manually.',
  'error.probe_timeout':
    'No complete reply within 30 seconds. Check the service or lower the reasoning level.',
  'error.probe_empty': 'The service returned no text. Check that the model supports chat.',
  'error.invalid_keyless': 'Keyless access only works for loopback addresses and can’t include a key.',
  'error.credential_in_profile':
    'The key appears in public fields. Check the service address, name and model ID.',
  'error.invalid_credential': 'The key format is invalid. Remove spaces and line breaks.',
  'error.invalid_connection': 'Check the connection name, model ID and reasoning protocol.',
  'error.credential_scope': 'A key can only be reused for the full address of its original service.',
  'error.invalid_preset':
    'The model isn’t in the current service catalog, or the address doesn’t match the preset.',
  'error.unsupported_thinking': 'This model doesn’t support the chosen reasoning level. Choose another.',
  'error.no_credentials': 'The connection is missing a key. Add it in settings.',
  'error.connection_exists': 'That connection name is already in use. Choose another.',
  'error.invalid_endpoint': 'The service address must use HTTPS or a loopback address.',
  'error.invalid_limit':
    'Capacity must be a positive whole number, and the output reserve must be smaller than the context window.',
  'error.temporary_connection': 'A temporary connection can’t be saved as the default model.',
  'error.model_changed':
    'The model or reasoning level changed in another window. The message wasn’t sent. Check and send again.',
  'error.model_target_changed':
    'The model service changed or the old target wasn’t recorded. Switch models and check the address first.',
  'error.settings_too_large':
    'Settings would exceed 1 MiB. The old configuration was kept. Try a temporary connection.',
  'error.settings_changed': 'Configuration changed. Check it again.',
  'error.missing_skill': 'The selected skill can’t be found. Remove it or choose another.',
  'error.missing_path': 'The selected path no longer exists. Choose it again.',
  'error.missing_attachment': 'The attachment no longer exists. Remove it and add it again.',
  'error.invalid_attachment': 'Attachment details are invalid. Add it again.',
  'error.attachment_too_large': 'The attachment exceeds 16 MiB. Choose a smaller file.',
  'error.corrupt_attachment': 'The attachment is damaged. Add it again.',
  'error.empty_message': 'Enter a message or add an attachment.',
  'error.attachment_uploading': 'Attachments are still uploading. Please wait.',
  'error.attachment_failed': 'An attachment failed to upload. Retry or remove it before sending.',
  'error.unsupported_file': 'This file type or size isn’t supported.',
  'error.revision_conflict': 'Another window changed the settings. Check and try again.',
  'error.page_expired':
    'The continuation has expired. Go back to the tool record to see returned excerpts.',
  'error.stale_action': 'This action has expired. Check the latest state and try again.',
  'error.stale_epoch': 'The service restarted. Check the target again.',
  'error.stale_range': 'The selected range was replaced. Choose it again on the current path.',
  'error.stale_point': 'The original record position can’t be found. Go back and choose again.',
  'error.stale_delivery': 'The message status changed. Check the queue.',
  'error.impact_changed': 'The impact changed. Review it before confirming.',
  'error.creation_failed':
    'Couldn’t create the session. The name and first task were kept. Check and create it again.',
  'error.creation_pending':
    'The session is still being created. Check again later with the same request.',
  'error.missing_session_data':
    'Session data can’t be found. Opening stopped. Check the data directory and backups.',
  'error.session_busy': 'Another service is using this session.',
  'error.missing_session': 'The session was deleted or isn’t in this workspace.',
  'error.missing_branches': 'This branch is no longer available. Refresh the session and try again.',
  'error.branch_pin_limit': 'All 10 sidebar slots are pinned. Unpin a branch first.',
  'error.archived': 'Archived sessions are read-only.',
  'error.invalid_workspace': 'Enter an absolute path or a path starting with ~/.',
  'error.stale_project_preview':
    'The project was opened, closed or changed elsewhere. Close this dialog, add the project again and review its permissions.',
  'error.picker_busy': 'A folder picker is already open. Finish or cancel it first.',
  'error.picker_unavailable': 'The system picker didn’t open. Enter the project path instead.',
  'error.workspace_changed':
    'The directory identity changed. Close the old project, check the path and open it again.',
  'error.overlapping_workspace':
    'This folder overlaps an open project. Close the overlapping project first.',
  'error.terminal_required':
    'The terminal locked this folder or an overlapping project. Open the locked project there or change its read-only permission explicitly.',
  'error.stale_grant':
    'Project permissions changed. Check the project and permissions before continuing.',
  'error.stale_approval': 'This request was handled, cancelled or expired. No confirmation is needed.',
  'error.invalid_mcp_config': 'Check the MCP server name, transport and connection details.',
  'error.duplicate_mcp_server': 'A server with that name already exists in this project.',
  'error.mcp_limit':
    'This project has reached its MCP limit. Remove unused servers or reduce the tool list.',
  'error.mcp_unavailable':
    'This MCP server is unavailable. Check project permissions and enable the server.',
  'error.mcp_busy': 'The MCP server is busy. Refresh its status before trying again.',
  'error.mcp_connection_failed':
    'Couldn’t connect to the MCP server. Check its address or startup options and test again.',
  'error.mcp_timeout':
    'The MCP request timed out. Check the external service for changes before retrying.',
  'error.mcp_disconnected':
    'The MCP server disconnected. Check the external service for changes before reconnecting.',
  'error.mcp_cancelled':
    'The MCP request was cancelled. Check the external service if a call was already sent.',
  'error.mcp_invalid_response':
    'The MCP server returned an invalid response. Check its configuration and any external changes.',
  'error.mcp_auth_failed':
    'MCP authentication failed. Check access and enter a valid token for this connection.',
  'error.mcp_call_failed':
    'The MCP tool call failed. Check the external service for changes before retrying.',
  'error.workspace_busy':
    'Tasks are still running in this project. Wait or pause them before raising permissions.',
  'error.invalid_recent': 'Recent projects can’t be read. Check recent.json in the data directory.',
  'error.trust_not_revoked':
    'The project closed, but saved trust couldn’t be removed. Check recent.json in the data directory, remove the recent entry and restart.',
  'error.missing_workspace': 'That folder wasn’t found. Check the path.',
  'error.invalid_appearance': 'Check the font name and size.',
  'error.invalid_request': 'Input is incomplete or malformed.',
  'error.invalid_name': 'Names must be 1 to 200 characters.',
  'error.queue_overflow': 'Queued messages exceed the input budget.',
  'error.queue_changed': 'The queue changed. Check it again.',
  'error.user_stop': 'Stopped. Queue order is preserved.',
  'error.capacity_exceeded': 'The input exceeds capacity. Compact the context or switch models.',
  'error.no_savings': 'The auto summary saved no space. The original was kept.',
  'error.material_too_large':
    'The full material exceeds the model capacity. Narrow the range or use a model with a larger window.',
  'error.summary_failed': 'Couldn’t generate the summary. The original was kept.',
  'error.summary_too_large':
    'The material for the summary exceeds the model window. The original was kept.',
  'error.call_limit': 'This session has used all its model calls.',
  'error.repeated_tool_failure':
    'The same action failed 3 times in a row. This branch is paused. Add instructions or press Continue to keep going.',
  'error.repeated_send':
    'The same message was sent to the same branch 3 times in a row. The branch is paused. Sent messages are kept.',
  'error.unauthorized': 'The model service rejected the credentials. Check the key.',
  'error.provider_context_limit':
    'The model service reports the context limit was exceeded. Compact the context or switch models.',
  'error.provider_timeout':
    'The model connection returned no data for a long time. Check the service and continue.',
  'error.provider_too_large':
    'The model returned more data than allowed. Received content was kept. Reduce output or check the service.',
  'error.provider_failed': 'The model request failed. Check the connection.',
  'error.provider_busy': 'The model service is temporarily unavailable. Continue later.',
  'error.provider_quota':
    'The model service has insufficient quota. Check the account or switch connections.',
  'error.model_unavailable': 'The model is unavailable. Check the service address and model name.',
  'error.output_limit':
    'The output limit was reached; reasoning also uses output budget. Lower the reasoning level or raise the output reserve in Edit model → Model capacity, then continue. For a file too large for one response, ask the agent to write it in parts.',
  'error.incomplete_stream': 'The model connection was interrupted. Received content was kept.',
  'error.execution_failed': 'This turn didn’t finish. Check the records.',
  'error.rate_limited': 'The model service is rate limiting requests.',
  'error.invalid_retry': 'Check the retry count and interval; both must be whole numbers in range.',
  'error.storage_interrupted': 'Saving was interrupted. Check the records already written.',
  'error.untrusted_workspace': 'This workspace isn’t authorized yet.',
  'error.too_large': 'The request is too large. Shorten the text.',
  'error.process_exit': 'Work was still unfinished when the service last exited.',
  'error.session_missing': 'The current session is unavailable.',
  'error.no_receipt': 'No receipt was found. Check history and the queue first.',
  'error.internal_error': 'The service couldn’t complete the action. Check the latest state.',
  'error.invalid_language': 'Choose a supported language.',
  'error.unhandled': 'Something didn’t work ({code})',
} as const

export type ErrorKey = keyof typeof en
const zhCN: Record<ErrorKey, Message> = {
  'error.protected_path': '此路径受保护，无法通过文件工具访问。',
  'error.linked_file': '该文件有多个硬链接，无法确认访问范围。',
  'error.read_only': '项目为只读模式，无法修改文件或项目设置。',
  'error.unsafe_control_file': '项目指令、技能和设置必须使用独立文件，请核对目录和链接。',
  'error.unsafe_data_directory': '数据目录已变更或包含链接，请核对实际路径并重启。',
  'error.unsafe_data_permissions': '请使用当前用户独占写权限的数据目录。',
  'error.unsafe_database_file': '数据文件或其日志有异常链接，请检查本机数据目录。',
  'error.data_in_workspace':
    '项目与 Trees 数据目录不能互相包含。请选择具体的项目文件夹，例如 ~/Projects/demo。',
  'error.access_denied': '当前浏览器还没有登录，或登录已过期。',
  'error.offline': '连接中断，只能查看已加载的内容。',
  'error.not_found': '没有找到对应记录，请刷新后核对。',
  'error.wrong_session': '当前会话已切换，请重新选择。',
  'error.incomplete_reply': '回复未收完整，正在核对结果。',
  'error.unknown_model': '当前模型未配置，请选择可用连接。',
  'error.local_unavailable': '本机服务没有响应，请确认服务已启动，也可以手动填写模型标识。',
  'error.catalog_unavailable': '无法读取模型列表。请检查地址和服务状态，或手动填写模型标识。',
  'error.invalid_model_list': '模型列表过大或格式错误，请手动填写模型标识。',
  'error.probe_timeout': '30 秒内没有收到完整回复，请核对服务或降低思考等级。',
  'error.probe_empty': '服务没有返回文字。请核对模型是否支持对话。',
  'error.invalid_keyless': '免密仅用于本机回环地址，不能同时提供密钥。',
  'error.credential_in_profile': '密钥出现在公开字段中，请核对服务地址、名称和模型标识。',
  'error.invalid_credential': '密钥格式有误，请去掉空格和换行。',
  'error.invalid_connection': '请检查连接名称、模型标识和思考协议。',
  'error.credential_scope': '同一密钥只能绑定到原服务的完整地址。',
  'error.invalid_preset': '模型不在当前服务目录中，或服务地址与预设不一致。',
  'error.unsupported_thinking': '此模型不支持所选思考等级，请重新选择。',
  'error.no_credentials': '连接缺少密钥，请在设置中补充。',
  'error.connection_exists': '这个连接名已被使用，请换一个名称。',
  'error.invalid_endpoint': '服务地址须为 HTTPS 或本机回环地址。',
  'error.invalid_limit': '容量应为正整数，输出预留须小于上下文窗口。',
  'error.temporary_connection': '临时连接不能保存为默认模型。',
  'error.model_changed': '模型或思考等级已在另一窗口改变。消息未发送，请核对后再发送。',
  'error.model_target_changed': '模型服务已变化或旧目标未记录，请先切换模型并核对服务地址。',
  'error.settings_too_large': '设置将超过 1 MiB。原配置已保留，可尝试使用临时连接。',
  'error.settings_changed': '配置已改变，请重新核对。',
  'error.missing_skill': '找不到所选技能，请移除或选择其他技能。',
  'error.missing_path': '所选路径已不存在，请重新选择。',
  'error.missing_attachment': '附件已不存在，请移除后重新添加。',
  'error.invalid_attachment': '附件信息有误，请重新添加。',
  'error.attachment_too_large': '附件超过 16 MiB，请选择较小的文件。',
  'error.corrupt_attachment': '附件内容已损坏，请重新添加。',
  'error.empty_message': '请输入消息或添加附件。',
  'error.attachment_uploading': '正在上传附件，请稍候。',
  'error.attachment_failed': '有附件上传失败，请重试或移除后再发送。',
  'error.unsupported_file': '文件格式或大小不受支持。',
  'error.revision_conflict': '另一窗口修改了设置，请核对后再试。',
  'error.page_expired': '续读材料已失效，请回到工具记录查看已返回的片段。',
  'error.stale_action': '当前操作已过期，请核对最新状态后再试。',
  'error.stale_epoch': '服务已重启，请重新核对操作对象。',
  'error.stale_range': '原选区已被替换，请回到当前路径重新选择。',
  'error.stale_point': '找不到原来的记录位置，请返回后重新选择。',
  'error.stale_delivery': '消息状态已经改变，请核对队列。',
  'error.impact_changed': '影响范围已改变，请重新查看后确认。',
  'error.creation_failed': '会话创建失败，已保留名称和首条任务。请核对后重新创建。',
  'error.creation_pending': '会话仍在创建，请稍后按原请求核对。',
  'error.missing_session_data': '找不到会话数据，已停止打开。请检查数据目录和备份。',
  'error.session_busy': '另一个服务正在使用这个会话。',
  'error.missing_session': '会话已删除或不在当前工作区。',
  'error.missing_branches': '该分支不可用，请刷新会话后重试。',
  'error.branch_pin_limit': '已置顶 10 个分支，请先取消置顶一个分支。',
  'error.archived': '已归档，只能查看。',
  'error.invalid_workspace': '请输入本机项目的绝对路径，或以 ~/ 开头的路径。',
  'error.stale_project_preview':
    '项目已在别处打开、关闭或变更权限。请关闭此对话框，再次添加并核对权限。',
  'error.picker_busy': '已有文件夹选择窗口，请先完成或取消上一次选择。',
  'error.picker_unavailable': '没有打开系统选择窗口，请改为输入项目路径。',
  'error.workspace_changed': '目录身份已变更。请关闭旧项目，再核对实际路径后打开。',
  'error.overlapping_workspace': '此目录与已打开的项目互相包含。请先关闭重叠的项目。',
  'error.terminal_required':
    '终端已锁定此目录或与它重叠的项目。请在终端打开锁定的项目，或明确调整其只读权限。',
  'error.stale_grant': '项目权限已经改变，请核对当前项目与权限后再操作。',
  'error.stale_approval': '此请求已处理、取消或过期，无需再确认。',
  'error.invalid_mcp_config': '请检查 MCP 服务名称、连接方式和目标。',
  'error.duplicate_mcp_server': '当前项目已有同名 MCP 服务，请更换名称。',
  'error.mcp_limit': '当前项目的 MCP 配置已达上限，请移除不用的服务或减少工具数量。',
  'error.mcp_unavailable': 'MCP 服务不可用，请检查项目权限并启用服务。',
  'error.mcp_busy': 'MCP 服务正忙，请刷新状态后重试。',
  'error.mcp_connection_failed': '无法连接 MCP 服务，请核对地址或启动配置后重新测试。',
  'error.mcp_timeout': 'MCP 请求超时，请先核实外部服务是否已执行操作，再决定是否重试。',
  'error.mcp_disconnected': 'MCP 服务已断开，请先核实外部操作结果，再重新连接。',
  'error.mcp_cancelled': 'MCP 请求已取消。如果调用已发出，请核实外部操作结果。',
  'error.mcp_invalid_response': 'MCP 服务返回了无效响应，请检查服务配置并核实外部操作结果。',
  'error.mcp_auth_failed': 'MCP 认证失败，请核对访问权限并为本次连接重新输入有效令牌。',
  'error.mcp_call_failed': 'MCP 工具调用失败，请先核实外部操作结果，再决定是否重试。',
  'error.workspace_busy': '项目还有任务运行中。请等待任务结束或先暂停，再提高权限。',
  'error.invalid_recent': '最近项目记录无法读取，请核对数据目录中的 recent.json。',
  'error.trust_not_revoked':
    '项目已关闭，但未能清除保存的信任。请检查数据目录的 recent.json，移除最近记录后再重启。',
  'error.missing_workspace': '没有找到该目录，请核对路径。',
  'error.invalid_appearance': '请核对字体名称与字号。',
  'error.invalid_request': '输入不完整或格式不正确。',
  'error.invalid_name': '名称需要 1 至 200 个字符。',
  'error.queue_overflow': '排队内容超过单次输入预算。',
  'error.queue_changed': '队列已经变化，请重新核对。',
  'error.user_stop': '已停止，排队顺序保留。',
  'error.capacity_exceeded': '当前输入超过容量，请整理上下文或切换模型。',
  'error.no_savings': '自动摘要没有节约空间，原文已保留。',
  'error.material_too_large': '完整材料超过模型容量，请缩小范围或改用更大窗口的模型。',
  'error.summary_failed': '摘要生成失败，原文已保留。',
  'error.summary_too_large': '摘要所需材料超过模型窗口，原文已保留。',
  'error.call_limit': '本会话调用次数已用完。',
  'error.repeated_tool_failure':
    '同一操作连续 3 次返回相同错误，已暂停此分支。可以补充要求或点「继续」接着做。',
  'error.repeated_send': '连续 3 次向同一分支发送相同消息，已暂停这个分支。已发送的消息仍然保留。',
  'error.unauthorized': '模型服务拒绝了凭据，请检查密钥。',
  'error.provider_context_limit': '模型服务报告超出窗口，请整理上下文或更换模型。',
  'error.provider_timeout': '模型连接长时间没有返回数据，请检查服务后继续。',
  'error.provider_too_large': '模型返回的数据量超过限制，已保留收到的内容。请减少输出或检查服务。',
  'error.provider_failed': '模型服务请求失败，请检查连接。',
  'error.provider_busy': '模型服务暂时不可用，请稍后继续。',
  'error.provider_quota': '模型服务的可用额度不足，请检查账户或切换连接。',
  'error.model_unavailable': '模型不可用，请检查服务地址和模型名称。',
  'error.output_limit':
    '已达到输出上限，推理也会占用输出额度。请降低推理等级，或在「编辑模型 → 模型容量」调高输出预留后继续。文件太长时，可让 Agent 分多次写入。',
  'error.incomplete_stream': '模型连接中断，已保留收到的内容。',
  'error.execution_failed': '本轮未能完成，请核对记录。',
  'error.rate_limited': '模型服务正在限流。',
  'error.invalid_retry': '请检查重试次数和间隔，均须为范围内的整数。',
  'error.storage_interrupted': '保存中断，请核对已写入的记录。',
  'error.untrusted_workspace': '该工作区尚未授权。',
  'error.too_large': '请求过大，请缩短正文。',
  'error.process_exit': '上次服务退出时这项工作尚未结束。',
  'error.session_missing': '当前会话不可用。',
  'error.no_receipt': '尚未查到受理凭据，请先核对历史和队列。',
  'error.internal_error': '服务未能完成操作，请核对最新状态。',
  'error.invalid_language': '请选择支持的语言。',
  'error.unhandled': '操作未完成（{code}）',
}

export const errors = { en, zhCN }
