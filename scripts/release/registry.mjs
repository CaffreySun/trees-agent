import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const { VERSION, TAG, PREVIOUS_LATEST } = process.env
const base = 'https://registry.npmjs.org/'
const tar = readFileSync('package.tgz')
const integrity = 'sha512-' + hash('sha512', tar, 'base64')
const poll = process.argv[2] === 'public'
const retries = poll ? 60 : 2
for (let n = 0; n <= retries; n++) {
  try {
    const response = await fetch(base + '-/package/trees-agent/dist-tags', {
      signal: AbortSignal.timeout(15000),
    })
    assert(response.ok, 'Cannot verify distribution tags')
    const tags = await response.json()
    const latest = poll && TAG === 'latest' ? VERSION : PREVIOUS_LATEST
    if (tags.latest !== latest && (!poll || TAG !== 'latest')) throw Error('Unexpected change to latest')
    const record = await fetch(base + 'trees-agent/' + VERSION, { signal: AbortSignal.timeout(15000) })
    if (!poll) {
      assert.equal(record.status, 404, 'Version is present or unavailable for verification')
      console.log('Version is unused, current latest:', latest)
      break
    }
    assert.equal(tags[TAG], VERSION)
    assert(record.ok, 'Waiting for the package version')
    const pkg = await record.json()
    assert.equal(pkg.dist.integrity, integrity, 'Different package integrity')
    assert.equal(pkg.dist.tarball, base + 'trees-agent/-/trees-agent-' + VERSION + '.tgz')
    const download = await fetch(pkg.dist.tarball, { signal: AbortSignal.timeout(30000) })
    assert(download.ok, 'Waiting for the tarball')
    assert(
      Buffer.from(await download.arrayBuffer()).equals(tar),
      'Registry bytes differ from the tested tarball',
    )
    console.log('Public package verified', VERSION, TAG, integrity, tags)
    break
  } catch (e) {
    if (n === retries || e.message === 'Unexpected change to latest') throw e
    console.log('Waiting for npm metadata and tarball availability')
    await delay(poll ? 15000 : 1500)
  }
}
