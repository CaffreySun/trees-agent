import { Check } from 'lucide-react'
import { useState } from 'react'
import { describe, request } from './client.ts'
import { levelText } from './thinking.ts'
import type { Connection } from './types.ts'
import { Modal, useSettings } from './ui.tsx'

export function LocalModels({
  service,
  value,
  select,
}: {
  service: string
  value: string
  select: (id: string) => void
}) {
  const { space, online } = useSettings()
  const [models, set] = useState<string[]>()
  const [busy, reading] = useState(false)
  const [error, fail] = useState('')
  async function load() {
    reading(true)
    fail('')
    try {
      const values = await request<string[]>(space, '/connections/local-models', {
        service,
        confirmed: true,
      })
      set(values)
    } catch (e) {
      fail(describe(e))
      set(undefined)
    } finally {
      reading(false)
    }
  }
  return (
    <>
      <div className="row wrap">
        <button type="button" className="secondary" onClick={load} disabled={busy || !online}>
          {busy ? '正在读取…' : '获取本机模型'}
        </button>
        {models?.length ? (
          <select
            className="grow"
            aria-label="本机模型列表"
            value={models.includes(value) ? value : ''}
            onChange={(e) => select(e.target.value)}
          >
            <option value="" disabled>
              选择模型
            </option>
            {models.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        ) : (
          <small>{models ? '未找到模型，请手动填写' : '仅读取模型名称，不附带密钥'}</small>
        )}
      </div>
      {error && (
        <p role="alert" className="negative">
          {error}
        </p>
      )}
    </>
  )
}

export function Probe({ target }: { target: Connection }) {
  const { space, online } = useSettings()
  const [version] = useState(space.version)
  const [thinking, set] = useState(target.recommended)
  const [ok, passed] = useState(false)
  const [busy, testing] = useState(false)
  const stale = space.version !== version
  return (
    <Modal
      title="测试模型连接"
      back={ok ? '完成' : '取消'}
      submit={ok ? '再次测试' : '发送测试'}
      disabled={!online || busy || stale}
      onSubmit={async () => {
        testing(true)
        passed(false)
        try {
          const result = await request<{ ok: true }>(space, '/connections/probe', {
            id: target.id,
            version,
            thinking,
            confirmed: true,
          })
          passed(result.ok)
          return false
        } finally {
          testing(false)
        }
      }}
    >
      <section className="setting">
        <strong>
          {target.provider} / {target.model}
        </strong>
        <p dir="ltr">{target.baseUrl}</p>
      </section>
      {thinking && target.levels.length > 0 && (
        <label className="field">
          思考等级
          <select
            value={thinking}
            disabled={busy || stale || target.levels.length === 1}
            onChange={(e) => {
              set(target.levels[e.target.selectedIndex])
              passed(false)
            }}
          >
            {target.levels.map((level) => (
              <option value={level} key={level}>
                {levelText[level]}
                {target.levels.length === 1 ? ' · 固定' : level === target.recommended ? ' · 推荐' : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="muted">
        仅发送一次要求模型回复 OK
        的测试消息，不带项目材料、历史或工具。服务商可能计费。所选等级仅用于这次测试。
      </p>
      {stale ? (
        <p className="negative">连接设置已变更，请关闭后重新测试。</p>
      ) : ok ? (
        <p className="accent row" role="status">
          <Check />
          已收到模型回复，文字对话可用。
        </p>
      ) : busy ? (
        <p role="status" className="muted">
          等待模型回复，最多 30 秒…
        </p>
      ) : null}
    </Modal>
  )
}
