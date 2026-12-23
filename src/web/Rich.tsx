import { ArrowUpRight } from 'lucide-react'
import { isValidElement, memo, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { type Translator, useT } from './i18n.tsx'
import { CopyText, Modal, useDialogs } from './ui.tsx'

function Website({ href, children }: { href?: string; children?: ReactNode }) {
  const { open } = useDialogs()
  const tr = useT()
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
            title={tr('shell.rich.openTitle')}
            foot={
              <a className="external" href={target.href} rel="noopener noreferrer" target="_blank">
                {tr('shell.rich.openLink')}
                <ArrowUpRight />
              </a>
            }
          >
            <p>{tr('shell.rich.openNotice')}</p>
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
  const tr = useT()
  if (
    !isValidElement<{ className?: string; children?: ReactNode }>(children) ||
    typeof children.props.children !== 'string'
  )
    return <pre>{children}</pre>
  const language = children.props.className?.match(/^language-([a-zA-Z0-9#+.-]{1,24})$/)?.[1]
  return (
    <div className="snippet">
      <div className="row">
        <span>{language ?? tr('shell.rich.code')}</span>
        <span className="grow" />
        <CopyText text={children.props.children} label={tr('shell.rich.copyCode')} />
      </div>
      <pre>{children}</pre>
    </div>
  )
}
function componentsFor(tr: Translator): Components {
  return {
    img: ({ alt }) => <span>{alt || tr('shell.rich.image')}</span>,
    a: Website,
    pre: CodeBlock,
  }
}
export const Rich = memo(function Rich({ text }: { text: string }) {
  const tr = useT()
  return (
    <div className="markdown">
      <Markdown skipHtml remarkPlugins={[remarkGfm]} components={componentsFor(tr)}>
        {text}
      </Markdown>
    </div>
  )
})
