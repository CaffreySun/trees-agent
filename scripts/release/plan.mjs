import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd()
const read = (path) => readFileSync(path, 'utf8')
const save = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n')

export function nextRelease(current, channel, bump = 'auto', expected = '') {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(preview|rc)\.([1-9]\d*))?$/.exec(current)
  assert(match && match[0] === current, 'Unexpected source version')
  assert(['preview', 'rc', 'stable'].includes(channel), 'Unknown release channel')
  assert(['auto', 'patch', 'minor', 'major'].includes(bump), 'Unknown version increment')
  const [, major, minor, patch, phase, serial] = match
  const base = [major, minor, patch].map(Number)
  let version
  if (channel === 'stable') {
    assert(phase === 'rc' && bump === 'auto', 'Promote a tested RC with auto')
    version = base.join('.')
  } else {
    let n = 1
    if (bump !== 'auto' || !phase) {
      const index = bump === 'major' ? 0 : bump === 'minor' ? 1 : 2
      base[index]++
      base.fill(0, index + 1)
    } else if (phase === channel) {
      n = Number(serial) + 1
    } else {
      assert(channel === 'rc', 'Select a new version before returning to preview')
    }
    assert(Number.isSafeInteger(n))
    version = base.join('.') + '-' + channel + '.' + n
  }
  assert(base.every(Number.isSafeInteger))
  if (expected) assert.equal(version, expected, 'Unexpected release version')
  return { version, tag: channel === 'stable' ? 'latest' : channel }
}

export function releaseNotes(channel, version, subjects) {
  const label = {
    preview: 'Preview · 预览版',
    rc: 'Release candidate · 候选版',
    stable: 'Stable · 正式版',
  }[channel]
  const items = subjects.map((s) => '- ' + s.replace(/[<>&]/g, '').replace(/@/g, '@\u200b'))
  const install = 'npm install -g trees-agent@' + version
  return (
    ['## ' + version + ' · ' + label, '', '`' + install + '`', '', ...items].join('\n').trimEnd() + '\n'
  )
}

export function updateChangelog(log, version, notes) {
  const start = log.indexOf('\n## ')
  assert(start > 0 && !log.includes('\n## ' + version + ' '))
  // The leading Unreleased entries belong to this build. Leave older versions intact.
  const entries = log
    .slice(start)
    .replace(/^\n## Unreleased · 未发布\r?\n/, '\n### Changes for users · 用户可见的变化\n')
  return log.slice(0, start) + '\n' + notes + entries
}

// The write-capable job independently derives the same five edits from main.
// Never apply a patch supplied by an artifact to a privileged checkout.
export function planVersion(channel, bump, expected) {
  const pkg = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  const previous = pkg.version
  assert.equal(pkg.name, 'trees-agent')
  assert.equal(pkg.publishConfig.registry, 'https://registry.npmjs.org/')
  assert.equal(pkg.publishConfig.access, 'public')
  assert.equal(lock.version, previous)
  assert.equal(lock.packages[''].version, previous)
  const { version, tag } = nextRelease(previous, channel, bump, expected)
  const base =
    git('tag', '--list', 'v' + previous) ||
    git('log', '-1', '--format=%H', '-S' + previous, '--', 'package.json')
  assert(base, 'Missing previous release boundary')
  git('merge-base', '--is-ancestor', base, 'HEAD')
  if (channel === 'stable') {
    git(
      'diff',
      '--exit-code',
      '--quiet',
      base,
      'HEAD',
      '--',
      'src',
      'scripts',
      'package.json',
      'package-lock.json',
    )
  }
  const subjects = git('log', '--no-merges', '--format=%s', base + '..HEAD')
    .split('\n')
    .filter(Boolean)
  const notes = releaseNotes(channel, version, subjects)
  function apply() {
    writeFileSync('CHANGELOG.md', updateChangelog(read('CHANGELOG.md'), version, notes))
    pkg.version = version
    pkg.publishConfig.tag = tag
    lock.version = version
    lock.packages[''].version = version
    save('package.json', pkg)
    save('package-lock.json', lock)
    for (const path of ['docs/guide/en.md', 'docs/guide/zh-CN.md']) {
      const text = read(path)
      assert(text.includes(previous), 'Update the version in ' + path)
      writeFileSync(path, text.replaceAll(previous, version))
    }
  }
  return { previous, version, tag, notes, apply }
}

async function prepare() {
  const { CHANNEL, BUMP, EXPECTED_VERSION, GITHUB_OUTPUT, RUNNER_TEMP } = process.env
  const out = join(RUNNER_TEMP, 'release')
  mkdirSync(out, { recursive: true })
  const { previous, version, tag, notes, apply } = planVersion(CHANNEL, BUMP, EXPECTED_VERSION)
  const response = await fetch('https://registry.npmjs.org/trees-agent', {
    signal: AbortSignal.timeout(30000),
  })
  assert(response.ok, 'Cannot read npm metadata')
  const registry = await response.json()
  assert(registry.versions[previous], 'Source version has not been published')
  assert(!registry.versions[version], 'Version already published')
  assert(!git('tag', '--list', 'v' + version), 'Release tag already exists')
  if (CHANNEL === 'stable')
    assert.equal(registry['dist-tags'].rc, previous, 'Only promote the active RC')
  const latest = registry['dist-tags'].latest
  assert(/^[0-9]+\.[0-9]+\.[0-9]+(?:-(preview|rc)\.[0-9]+)?$/.test(latest))
  apply()
  writeFileSync(join(out, 'notes.md'), notes)
  appendFileSync(GITHUB_OUTPUT, 'version=' + version + '\ntag=' + tag + '\nlatest=' + latest + '\n')
  console.log(previous, '→', version, '(' + tag + ')')
}

if (import.meta.main) await prepare()
