import {
  ArrowLeft,
  ArrowUp,
  AtSign,
  Box,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  GitBranch,
  Slash,
  Square,
  X,
} from 'lucide-react'
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Input } from '../core/index.ts'
import { ControlDialog } from './Controls.tsx'
import { describe, request, uncertain } from './client.ts'
import { useLoad } from './live.ts'
import { Effort } from './ModelChoice.tsx'
import { Queue } from './Queue.tsx'
import { edit, replaceToken, type Token, trigger } from './state/input.ts'
import { candidates, type Option } from './state/menu.ts'
import type { EditTarget, Folder as Entries } from './types.ts'
import { action, Icon, lookup, modelTitle, useDialogs, useSite, useTree } from './ui.tsx'
export function Composer() {
  const { branch: b, space, snapshot: s, edit: launch, command, writable, control } = useTree()
  const { dispatch, local, notify } = useSite()
  const { open } = useDialogs()
  const draft = local.drafts[b.id] ?? { text: '' }
  const ref = useRef<HTMLTextAreaElement>(null),
    list = useRef<HTMLDivElement>(null)
  const [parent, folder] = useState('.'),
    [pos, move] = useState(0),
    [index, highlight] = useState(0),
    [closed, hide] = useState(true)
  const [shortcut, choose] = useState<Token>()
  const query = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const selection = useRef<number | undefined>(undefined)
  const token = shortcut ?? (closed ? undefined : trigger(draft, pos))
  const path = token?.symbol === '@' ? '/browse?parent=' + encodeURIComponent(parent) : undefined
  const entries = useLoad<Entries>(path, (signal) => request(space.id, path ?? '', undefined, signal))
  const options = candidates(token, space, s, entries.value)
  const model = space.connections.find((m) => m.id === b.model)
  const reviewTarget = model && model.modelTarget !== b.modelTarget
  const hasModel = model?.available && !reviewTarget
  const [switching, switchingNow] = useState(false)
  const next =
    b.executionModel &&
    (b.executionModel !== b.model || b.executionThinking !== (b.thinking ?? model?.recommended))
  const selected = Math.min(index, options.length - 1)
  const sending = useRef<string | undefined>(undefined)
  const set = (draft: Input) => dispatch({ type: 'edit', branch: b.id, draft })
  function close() {
    choose(undefined)
    hide(true)
    highlight(0)
    folder('.')
  }
  function show(symbol: Token['symbol']) {
    close()
    if (shortcut?.symbol === symbol) {
      ref.current?.focus()
      return
    }
    let at = ref.current?.selectionStart ?? draft.text.length
    for (const m of draft.mentions ?? []) if (m.span && m.span[0] < at && at < m.span[1]) at = m.span[1]
    choose({ symbol, start: at, end: at, query: '' })
  }
  const visible = !!token
  useEffect(() => {
    if (!visible) return
    function outside(e: Event) {
      const target = e.target
      if (
        !(target instanceof Element) ||
        list.current?.contains(target) ||
        target.closest('.compose-shortcuts')
      )
        return
      if (target === ref.current && !shortcut) return
      choose(undefined)
      hide(true)
      highlight(0)
      folder('.')
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [visible, shortcut])
  function go(dir: string) {
    folder(dir)
    highlight(0)
    if (shortcut) {
      choose({ ...shortcut, query: '' })
      query.current?.focus()
    } else ref.current?.focus()
  }
  function pick(item: Option) {
    if (!token) return
    if (item.kind === 'command') {
      if (!writable) return
      if ((item.id === 'fork' || item.id === 'replace') && !b.tip.record) {
        notify('当前分支没有可选段，请先发送消息。')
        return
      }
      if (item.id === 'direct' && s.branches.length < 2) {
        notify('当前会话只有一个分支。')
        return
      }
    }
    const next = replaceToken(draft, token, item)
    const caret = token.end + next.text.length - draft.text.length
    close()
    set(next)
    if (item.kind === 'command') {
      launch(item.id as EditTarget)
      return
    }
    selection.current = caret
    move(caret)
  }
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (shortcut?.symbol) query.current?.focus()
    if (selection.current !== undefined) {
      el.focus()
      el.setSelectionRange(selection.current, selection.current)
      selection.current = undefined
    }
    el.style.height = 'auto'
    el.style.height = (draft.text ? Math.min(el.scrollHeight + 1, 220) : 46) + 'px'
  }, [draft.text, shortcut?.symbol])
  useEffect(() => {
    if (selected >= 0)
      list.current
        ?.querySelector<HTMLElement>('[data-active="true"]')
        ?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  async function send() {
    if (!draft.text.trim() || !writable || switching || token || composing.current) return
    if (!hasModel) {
      open(<ControlDialog target={b} kind="model" />)
      return
    }
    if (sending.current === draft.text && ref.current?.value === '') return
    const op = crypto.randomUUID()
    const branch = b.id
    sending.current = draft.text
    dispatch({ type: 'begin', branch, operationId: op })
    close()
    ref.current?.focus()
    try {
      await command({ ...draft, kind: 'send', to: branch }, op)
      dispatch({ type: 'ack', operationId: op })
    } catch (e) {
      dispatch({ type: uncertain(e) ? 'uncertain' : 'failed', operationId: op })
      notify(uncertain(e) ? '正在核对原投递，不会自动重发。' : describe(e))
    } finally {
      sending.current = undefined
    }
  }
  function press(e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) {
    if (e.nativeEvent.isComposing || composing.current || e.keyCode === 229) return
    if (token) {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        ref.current?.focus()
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        if (options.length)
          highlight((selected + options.length + (e.key === 'ArrowDown' ? 1 : -1)) % options.length)
        return
      }
      if (
        e.key === 'ArrowRight' &&
        options[selected]?.folder &&
        (shortcut ? e.currentTarget.selectionStart === shortcut.query.length : pos === draft.text.length)
      ) {
        e.preventDefault()
        go(options[selected].id)
        return
      }
    }
    if (e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    if (e.repeat) return
    if (token) {
      if (options[selected]) pick(options[selected])
      return
    }
    void send()
  }
  const stop = action(b, 'stop') && !!(b.active || b.jobs?.length || b.automatic)
  return (
    <div className="compose-wrap">
      <div className="content-width">
        <Queue />
        <div className="compose">
          {token && (
            <div className="suggestions" ref={list}>
              {shortcut && (
                <div className="row filter-options">
                  <input
                    ref={query}
                    className="grow"
                    aria-label="筛选候选项"
                    placeholder={shortcut.symbol === '@' ? '搜索当前目录或分支' : '搜索命令或技能'}
                    value={shortcut.query}
                    onChange={(e) => {
                      choose({ ...shortcut, query: e.target.value })
                      highlight(0)
                    }}
                    onKeyDown={press}
                  />
                  <Icon
                    label="关闭候选项"
                    onClick={() => {
                      close()
                      ref.current?.focus()
                    }}
                  >
                    <X />
                  </Icon>
                </div>
              )}
              {token.symbol === '@' && parent !== '.' && (
                <button
                  type="button"
                  onClick={() => go(parent.split('/').slice(0, -1).join('/') || '.')}
                >
                  <ArrowLeft />
                  {parent}
                </button>
              )}
              {options.map((x, i) => (
                <div key={x.kind + '/' + x.id}>
                  {x.group !== options[i - 1]?.group && <small>{x.group}</small>}
                  <div className="option row" data-active={selected === i}>
                    <button
                      type="button"
                      className="grow"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(x)}
                    >
                      {x.kind === 'branch' ? (
                        <GitBranch />
                      ) : x.kind === 'path' ? (
                        x.folder ? (
                          <Folder />
                        ) : (
                          <FileText />
                        )
                      ) : (
                        <span>/</span>
                      )}
                      <span className="cut">{x.label}</span>
                      <span className="muted cut">{x.hint}</span>
                    </button>
                    {x.folder && (
                      <Icon label={'进入目录 ' + x.label} onClick={() => go(x.id)}>
                        <ChevronRight />
                      </Icon>
                    )}
                  </div>
                </div>
              ))}
              {!options.length && (
                <small>
                  {entries.error ??
                    (path && !entries.value ? '正在读取目录…' : '无匹配项，按 Esc 继续输入')}
                </small>
              )}
            </div>
          )}
          {(!!draft.skills?.length || !!draft.mentions?.length) && (
            <div className="chips">
              {draft.skills?.map((key) => (
                <button
                  type="button"
                  key={key}
                  onClick={() => set({ ...draft, skills: draft.skills?.filter((s) => s !== key) })}
                >
                  / {space.skills.find((s) => s.id === key)?.name ?? '已变更的技能'}
                  <X />
                </button>
              ))}
              {draft.mentions?.map((m) => (
                <span key={m.id + '/' + m.span?.[0]} title={m.id}>
                  @ {m.kind === 'branch' ? lookup(s, m.id) : m.id}
                </span>
              ))}
            </div>
          )}
          <textarea
            aria-label="消息"
            ref={ref}
            value={draft.text}
            rows={1}
            placeholder={b.active ? '补充任务，发送后按序排队…' : '给当前分支发消息…'}
            onChange={(e) => {
              const next = edit(draft, e.target.value)
              set(next)
              move(e.target.selectionStart)
              hide(false)
              highlight(0)
              if (!trigger(next, e.target.selectionStart)) folder('.')
            }}
            onCompositionStart={() => {
              composing.current = true
            }}
            onCompositionEnd={() => {
              composing.current = false
            }}
            onSelect={(e) => move(e.currentTarget.selectionStart)}
            onKeyDown={press}
          />
          <div className="compose-shortcuts">
            <Icon label="引用文件或分支" active={shortcut?.symbol === '@'} onClick={() => show('@')}>
              <AtSign />
            </Icon>
            <Icon label="命令与技能" active={shortcut?.symbol === '/'} onClick={() => show('/')}>
              <Slash />
            </Icon>
          </div>
          <div className="row compose-actions">
            <button
              className="model-btn"
              type="button"
              aria-label="切换模型"
              disabled={!writable || switching}
              title={modelTitle(space, b.model) + (model ? ' · ' + model.baseUrl : '')}
              onClick={() => open(<ControlDialog target={b} kind="model" />)}
            >
              <Box />
              <span className="cut">
                {next ? '下轮 · ' : ''}
                {reviewTarget ? (
                  '核对模型服务'
                ) : hasModel ? (
                  <>
                    <span className="provider-name">{model.provider} / </span>
                    {model.model}
                  </>
                ) : (
                  modelTitle(space, b.model)
                )}
              </span>
              <ChevronDown />
            </button>
            <Effort
              compact
              model={reviewTarget ? undefined : model}
              value={b.thinking}
              disabled={!writable || switching || !hasModel}
              change={async (thinking) => {
                switchingNow(true)
                try {
                  await control({ kind: 'model', model: b.model, thinking }, b)
                  ref.current?.focus()
                } catch (e) {
                  notify(describe(e))
                } finally {
                  switchingNow(false)
                }
              }}
            />

            <span className="grow" />
            {stop && (
              <Icon
                label="停止分支"
                className="stop"
                disabled={!writable}
                onClick={() => open(<ControlDialog target={b} kind="stop" />)}
              >
                <Square />
              </Icon>
            )}
            <Icon
              label="发送消息"
              disabled={!draft.text.trim() || !writable || switching || !!token}
              onClick={send}
              className="send"
            >
              <ArrowUp />
            </Icon>
          </div>
        </div>
      </div>
    </div>
  )
}
