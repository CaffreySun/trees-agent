import { readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'

const read = (file) => readFileSync(file, 'utf8').trim()

function licenseFiles(root, name, version) {
  const text = []
  for (const file of readdirSync(root).sort()) {
    if (/^(licen[cs]e|notice|copying)([.-]|$)/i.test(file)) text.push(read(root + '/' + file))
    if (file === 'THIRD_PARTY_NOTICES') {
      const folder = root + '/' + file
      for (const entry of readdirSync(folder).sort()) text.push(read(folder + '/' + entry))
    }
  }
  // Pi publishes its MIT license at the monorepo root only.
  // https://github.com/earendil-works/pi/blob/v1.10.0/LICENSE
  if (name.startsWith('@earendil-works/pi-') && version === '1.10.0')
    text.unshift(read('scripts/licenses/pi-LICENSE.txt'))
  if (name === 'data-uri-to-buffer' && version === '4.0.1') {
    const license = read(root + '/README.md')
      .split('(The MIT License)')[1]
      ?.split('[rfc]:')[0]
    if (license) text.push('MIT License\n' + license.trimEnd())
  }
  if (!text.length) throw new Error('Missing license: ' + name + '@' + version)
  return text.join('\n\n')
}

export function notices(...metafiles) {
  const lock = JSON.parse(read('package-lock.json')).packages
  const packages = new Set()
  for (const meta of metafiles)
    for (const output of Object.values(meta.outputs))
      for (const [file, info] of Object.entries(output.inputs)) {
        if (!info.bytesInOutput || !file.startsWith('node_modules/')) continue
        let root = posix.dirname(file)
        while (root !== '.' && !lock[root]) root = posix.dirname(root)
        if (root === '.') throw new Error('Untracked input: ' + file)
        packages.add(root)
      }
  const parts = ['Third-party software bundled into Trees Agent by esbuild (CLI and Web).']
  for (const root of [...packages].sort()) {
    const { name, version, license } = JSON.parse(read(root + '/package.json'))
    if (version !== lock[root].version) throw new Error('Run npm ci to restore ' + name)
    parts.push(name + '@' + version + ' (' + license + ')\n\n' + licenseFiles(root, name, version))
  }
  return parts.join('\n\n-----\n\n') + '\n'
}
