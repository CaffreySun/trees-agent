import { requireThat } from '../core/ledger.ts'

export const maxFileBytes = 16 * 1024 * 1024

export function checkRevision(file: {
  source: string | undefined
  before: string | null
  current: string | null
  links: number
  path: string
}) {
  requireThat(
    file.before === (file.source ?? null) && file.current === file.before,
    'file_changed',
    file.path,
  )
  if (file.before !== null) requireThat(file.links === 1, 'linked_file')
}

export function uniqueEdits(text: string, edits: readonly { oldText: string }[] | undefined) {
  requireThat(
    edits?.length &&
      edits.every(({ oldText }) => {
        const start = text.indexOf(oldText)
        return !!oldText && start !== -1 && start === text.lastIndexOf(oldText)
      }),
    'non_unique_match',
  )
}

const privateNames = new Set([
  '.git',
  '.trees',
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  '.config/gcloud',
  '.config/gh',
  '.config/glab-cli',
  '.config/git',
  '.config/gh-copilot',
  '.codex/auth.json',
  '.claude/.credentials.json',
  '.claude.json',
  '.yarnrc.yml',
  '.bundle/config',
  '.gitconfig',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.git-credentials',
  '.envrc',
  '.authinfo',
  'id_rsa',
  'id_ed25519',
  'id_dsa',
  'id_ecdsa',
  'credentials.json',
  'service-account.json',
])
// Applies to normalized paths, both requested and resolved. It cannot identify
// arbitrary secrets in source code, and it is not a sandbox for an enabled shell.
export function permitsPath(path: string, write = false) {
  const parts = path.normalize('NFKC').toLowerCase().split(/[\\/]/)
  return !parts.some((part, i) => {
    if (privateNames.has(part) || privateNames.has(parts[i - 1] + '/' + part)) return true
    if (/^\.env(?:\.|$)/.test(part) && !/^\.env\.(?:example|sample|template)$/.test(part)) return true
    if (/\.(?:pem|key|pfx|p12|jks|kdbx|keystore|keychain-db)$/.test(part)) return true
    return write && (part === 'agents.md' || part === '.agents')
  })
}
