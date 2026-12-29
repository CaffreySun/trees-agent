import { useEffect, useRef, useState } from 'react'
import type { PluginRequest, PluginSource } from '../../protocol/plugins.ts'
import { describe } from '../client.ts'
import { useT } from '../i18n.tsx'
import { providerLabel } from '../locale.ts'
import { OpenProject } from '../Projects.tsx'
import type { LocalFolder } from '../types.ts'
import { Dialogs, lookup, Modal, TextArea, useSite } from '../ui.tsx'
import type { Owner } from './state.ts'
import { sessionName, TaskDialog } from './Task.tsx'
import { verifyDestination } from './target.ts'

type Reopen = { kind: 'reopen'; project: string; directory?: string }
export type PromptRequest = PluginRequest | Reopen
export type Answer = { value?: unknown; cancelled?: boolean }
export type Question = {
  id: string
  owner: Owner
  request: PromptRequest
  answer: (reply: Answer) => void
  visit: (origin: PluginSource) => void
}
function ReopenProject({ question, request }: { question: Question; request: Reopen }) {
  const site = useSite()
  const [opened, set] = useState<string>()
  const accepted = useRef(false)
  const tr = useT()
  const available = site.directory.folders.some((f) => f.space.id === request.project)
  useEffect(() => {
    if (opened && (opened !== request.project || available))
      question.answer({ value: opened === request.project })
  }, [opened, available, question, request.project])
  return opened ? (
    <Modal title={tr('plugins.reopen')}>
      <p>{tr('common.reading')}</p>
    </Modal>
  ) : (
    // OpenProject closes its own dialog as soon as the host accepts. Wait for
    // the resulting directory refresh before resolving the navigation request.
    <Dialogs
      onDismiss={() => {
        if (!accepted.current) question.answer({ cancelled: true })
      }}
    >
      <OpenProject
        controls={{
          ...site,
          go: (id) => {
            accepted.current = true
            set(id)
          },
        }}
        directoryHint={request.directory}
      />
    </Dialogs>
  )
}

function Source({
  question,
  request,
  folder,
}: {
  question: Question
  request: Extract<PluginRequest, { kind: 'source' }>
  folder: LocalFolder
}) {
  const tr = useT()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const { origin, text } = request
  const item = [...folder.active, ...folder.archive].find((s) => s.id === origin.session)
  const names = { branches: item?.branches ?? [] }
  async function visit() {
    wait(true)
    try {
      await verifyDestination(folder.space, origin, origin)
      question.visit(origin)
    } catch (error) {
      fail(describe(error))
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      medium
      title={tr('plugins.sourceTitle')}
      foot={
        <button type="button" className="primary" disabled={busy} onClick={visit}>
          {tr('plugins.enter')}
        </button>
      }
      back={tr('common.close')}
    >
      <small>{tr('plugins.origin', { name: question.owner.plugin.name })}</small>
      <p className="path">{folder.space.root}</p>
      <strong>
        {sessionName(folder, origin.session)} · {lookup(names, origin.branch)}
      </strong>
      <p className="path">
        {tr('plugins.sourceRecord', { record: origin.record, branch: lookup(names, origin.writer) })}
      </p>
      <small className="path">
        {tr('plugins.position')} · {origin.source}
      </small>
      <pre className="plugin-plain">{text}</pre>
      {error && (
        <p className="negative" role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}

function Decision({
  question,
  request,
}: {
  question: Question
  request: Extract<PluginRequest, { kind: 'confirm' | 'choose' | 'input' | 'suggest' | 'insert' }>
}) {
  const tr = useT()
  const [value, set] = useState(request.kind === 'input' ? (request.initial ?? '') : '')
  const { online } = useSite()
  const insert = request.kind === 'insert'
  const suggest = request.kind === 'suggest'
  const title = insert ? tr('plugins.insert') : suggest ? tr('plugins.generate') : request.title
  return (
    <Modal
      title={title}
      medium={insert || suggest}
      disabled={!online}
      submit={request.kind === 'choose' ? undefined : insert || suggest ? title : tr('plugins.confirm')}
      onSubmit={async () => {
        question.answer({ value: request.kind === 'input' ? value : true })
        return false
      }}
    >
      <strong>{tr('plugins.origin', { name: question.owner.plugin.name })}</strong>
      <small className="path">{question.owner.space.root}</small>
      {insert && <p>{tr('plugins.insertHint')}</p>}
      {request.kind === 'suggest' ? (
        <>
          <bdi>
            {providerLabel(request.provider)} / {request.model}
          </bdi>
          <p>{tr('plugins.suggestHint')}</p>
          <details open>
            <summary>{tr('plugins.materials')}</summary>
            <pre className="plugin-plain">{request.text}</pre>
          </details>
        </>
      ) : request.kind === 'choose' ? (
        request.items.map((item) => (
          <button
            type="button"
            className="secondary"
            disabled={!online}
            key={item.id}
            onClick={() => question.answer({ value: item.id })}
          >
            {item.label}
          </button>
        ))
      ) : (
        request.text && <pre className="plugin-plain">{request.text}</pre>
      )}
      {request.kind === 'input' && <TextArea label={request.title} value={value} set={set} focus />}
    </Modal>
  )
}

export function Prompt({ question }: { question: Question }) {
  const site = useSite()
  const { owner, request, answer } = question
  const folder = site.directory.folders.find(
    (f) => f.space.id === owner.space.id && f.space.grant === owner.space.grant,
  )
  if (!folder) return null
  if (request.kind === 'task')
    return (
      <TaskDialog
        task={request}
        folder={folder}
        name={owner.plugin.name}
        finish={(value) => answer({ value })}
      />
    )
  const dismiss = () =>
    answer(request.kind === 'source' ? { value: { opened: true } } : { cancelled: true })
  return (
    <Dialogs onDismiss={dismiss}>
      {request.kind === 'source' ? (
        <Source request={request} folder={folder} question={question} />
      ) : request.kind === 'reopen' ? (
        <ReopenProject request={request} question={question} />
      ) : request.kind === 'enter' || request.kind === 'notify' || request.kind === 'open' ? null : (
        <Decision question={question} request={request} />
      )}
    </Dialogs>
  )
}
