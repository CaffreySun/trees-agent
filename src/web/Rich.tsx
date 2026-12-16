import { ArrowUpRight } from 'lucide-react'
import { isValidElement, memo, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { CopyText, Modal, useDialogs } from './ui.tsx'

function Website({ href, children }: { href?: string; children?: ReactNode }) {
  const { open } = useDialogs()
  const target = href && /^https?:\/\//i.test(href) ? URL.parse(href) : null
  if (!target || target.username || target.password) return <span>{children}</span>
  return (
    <button
      type="button"
      className="website"
      title={target.origin}
      onClick={() =>
        open(
          <Modal
            title="确认打开网页"
            foot={
              <a className="external" href={target.href} rel="noopener noreferrer" target="_blank">
                打开网页
                <ArrowUpRight />
              </a>
            }
          >
            <p>链接来自模型输出。请核对实际地址，确认信任这个网站再继续。</p>
            <strong dir="ltr">{target.host}</strong>
            <code className="link-address" dir="ltr">
              {target.href}
            </code>
          </Modal>,
        )
      }
    >
      {children}
      <ArrowUpRight />
    </button>
  )
}
function CodeBlock({ children }: { children?: ReactNode }) {
  if (
    !isValidElement<{ className?: string; children?: ReactNode }>(children) ||
    typeof children.props.children !== 'string'
  )
    return <pre>{children}</pre>
  const language = children.props.className?.match(/^language-([a-zA-Z0-9#+.-]{1,24})$/)?.[1]
  return (
    <div className="snippet">
      <div className="row">
        <span>{language ?? '代码'}</span>
        <span className="grow" />
        <CopyText text={children.props.children} label="复制代码" />
      </div>
      <pre>{children}</pre>
    </div>
  )
}
const components: Components = {
  img: ({ alt }) => <span>{alt || '图片'}</span>,
  a: Website,
  pre: CodeBlock,
}
export const Rich = memo(function Rich({ text }: { text: string }) {
  return (
    <div className="markdown">
      <Markdown skipHtml remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </Markdown>
    </div>
  )
})
