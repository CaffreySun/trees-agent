import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { openCatalogDatabase } from '../../src/sdk/catalog.ts'

const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
const binary = resolve('dist/bin/trees-agent.js')

function cli(home: string, env: Record<string, string | undefined>, ...args: string[]) {
  return promisify(execFile)(process.execPath, [binary, ...args], {
    env: { HOME: home, PATH: process.env.PATH, ...env },
    cwd: home,
    encoding: 'utf8',
    timeout: 15000,
  })
}

// Await a command that must exit non-zero and return its exit details.
async function failure(promise: Promise<unknown>) {
  let result: { code?: number; stderr?: string } | undefined
  try {
    await promise
  } catch (error) {
    result = error as { code?: number; stderr?: string }
  }
  assert.ok(result, '命令应当失败')
  return result
}

// Save a preference the way the service would, leaving only catalog.db behind.
function saveLanguage(dataDir: string, value: 'auto' | 'en' | 'zh-CN') {
  mkdirSync(dataDir, { recursive: true })
  const catalog = openCatalogDatabase(dataDir)
  try {
    catalog.db
      .prepare(
        "INSERT INTO settings VALUES('language',?,0) ON CONFLICT(key) DO UPDATE SET value=excluded.value, revision=excluded.revision+1",
      )
      .run(JSON.stringify(value))
  } finally {
    catalog.close()
  }
}

test('帮助和版本按终端语言显示中文或英文，读取保存的偏好且不创建数据目录或数据库', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-cli-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dataDir = join(home, 'missing-data')

  const chinese = await cli(home, { LANG: 'zh_CN.UTF-8' }, '--help')
  assert.equal(chinese.stderr, '')
  assert.match(chinese.stdout, /^trees \[项目目录\] \[--read-only \| --write \| --allow-shell\]/)
  assert.match(chinese.stdout, / {2}--read-only {10}锁定本项目只读，网页无法解除锁定/)
  assert.match(chinese.stdout, / {2}-v, --version {8}查看版本/)
  assert.equal(existsSync(join(home, '.trees')), false)

  const english = await cli(home, { LANG: 'en_US.UTF-8' }, '--help')
  assert.equal(english.stderr, '')
  assert.match(
    english.stdout,
    /^trees \[project directory\] \[--read-only \| --write \| --allow-shell\]/,
  )
  assert.match(english.stdout, / {2}--read-only {13}Lock this project as read-only/)
  assert.match(english.stdout, / {2}-v, --version {11}Show the version/)
  assert.equal(existsSync(join(home, '.trees')), false)

  // LC_ALL wins over LANG, and an unsupported terminal language falls back to English.
  const overridden = await cli(home, { LANG: 'zh_CN.UTF-8', LC_ALL: 'en_US.UTF-8' }, '--help')
  assert.match(overridden.stdout, /^trees \[project directory\]/)
  const unsupported = await cli(home, { LANG: 'fr_FR.UTF-8' }, '--help')
  assert.match(unsupported.stdout, /^trees \[project directory\]/)

  const version = await cli(home, { LANG: 'zh_CN.UTF-8' }, '--version')
  assert.equal(version.stdout.trim(), manifest.version)
  assert.equal(existsSync(join(home, '.trees')), false)

  // Reading an explicit preference never touches the data directory either.
  saveLanguage(dataDir, 'en')
  assert.deepEqual(readdirSync(dataDir), ['catalog.db'])
  const savedEnglish = await cli(home, { LANG: 'zh_CN.UTF-8' }, '--data-dir', dataDir, '--help')
  assert.equal(savedEnglish.stderr, '')
  assert.match(savedEnglish.stdout, /^trees \[project directory\]/)
  assert.deepEqual(readdirSync(dataDir), ['catalog.db'])

  const zhDir = join(home, 'zh-data')
  saveLanguage(zhDir, 'zh-CN')
  const savedChinese = await cli(home, { LANG: 'en_US.UTF-8' }, '--data-dir', zhDir, '--help')
  assert.match(savedChinese.stdout, /^trees \[项目目录\]/)
  assert.deepEqual(readdirSync(zhDir), ['catalog.db'])

  // An unknown flag still reports with the saved preference of a known --data-dir.
  const invalid = await failure(
    cli(home, { LANG: 'en_US.UTF-8' }, '--data-dir', zhDir, '--read-only', '--write'),
  )
  assert.equal(invalid.code, 1)
  assert.match(
    invalid.stderr ?? '',
    /^Trees 无法启动。只能选择 --read-only、--write、--allow-shell 中的一项。/,
  )
})

test('状态、停止和启动提示按终端语言与保存的偏好显示，启动失败给出对应提示', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-cli-status-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const project = join(home, 'project')
  mkdirSync(project)

  const notRunningEn = await cli(home, { LANG: 'en_US.UTF-8' }, '--status')
  assert.equal(notRunningEn.stdout.trim(), 'The Trees background service isn’t running.')
  assert.equal(existsSync(join(home, '.trees')), false)
  const notRunningZh = await cli(home, { LANG: 'zh_CN.UTF-8' }, '--status')
  assert.equal(notRunningZh.stdout.trim(), 'Trees 后台未运行。')
  const stoppedEn = await cli(home, { LANG: 'en_US.UTF-8' }, '--stop')
  assert.equal(stoppedEn.stdout.trim(), 'The Trees background service isn’t running.')

  const missing = await failure(cli(home, { LANG: 'en_US.UTF-8' }, '--read-only'))
  assert.equal(missing.code, 1)
  assert.equal(
    (missing.stderr ?? '').trim(),
    'Trees couldn’t start. A project directory is missing. Give its path, or use . for the current directory. (workspace_required)',
  )
  const missingZh = await failure(cli(home, { LANG: 'zh_CN.UTF-8' }, '--read-only'))
  assert.equal(missingZh.code, 1)
  assert.equal(
    (missingZh.stderr ?? '').trim(),
    'Trees 无法启动。缺少项目目录。请写明路径，用 . 表示当前目录。 (workspace_required)',
  )
  const unknownFlag = await failure(cli(home, { LANG: 'en_US.UTF-8' }, '--bogus'))
  assert.equal(unknownFlag.code, 1)
  assert.equal(
    (unknownFlag.stderr ?? '').trim(),
    'Trees couldn’t start. Run trees --help to see usage. (ERR_PARSE_ARGS_UNKNOWN_OPTION)',
  )

  // Saved preference beats the terminal in both directions, including the
  // background service status lines and project access labels.
  try {
    const enHome = join(home, 'en-home')
    mkdirSync(join(enHome, '.trees'), { recursive: true })
    saveLanguage(join(enHome, '.trees'), 'en')
    const launched = await cli(enHome, { LANG: 'zh_CN.UTF-8' }, project, '--no-open')
    assert.match(
      launched.stdout,
      new RegExp('^Trees · ' + realpathSync(project) + ' · Read-only · Commands off$', 'm'),
    )
    assert.match(
      launched.stdout,
      /Open the workbench with this one-time link within five minutes\. The link can manage every project in this service, so don’t share it\./,
    )
    assert.match(
      launched.stdout,
      /The background service keeps running\. Use trees --status to check it and trees --stop to stop all projects\./,
    )
    const status = await cli(enHome, { LANG: 'zh_CN.UTF-8' }, '--status')
    assert.match(
      status.stdout,
      new RegExp(
        '^Trees ' +
          manifest.version.replaceAll('.', '\\.') +
          ' · PID \\d+ · 127\\.0\\.0\\.1:\\d+ · 1 project$',
        'm',
      ),
    )
    assert.match(
      status.stdout,
      new RegExp(
        '^' +
          realpathSync(project).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
          ' · Read-only · Commands off$',
        'm',
      ),
    )
    const stopped = await cli(enHome, { LANG: 'zh_CN.UTF-8' }, '--stop')
    assert.equal(stopped.stdout.trim(), 'Stopped the Trees background service and all projects.')

    const zhHome = join(home, 'zh-home')
    mkdirSync(join(zhHome, '.trees'), { recursive: true })
    saveLanguage(join(zhHome, '.trees'), 'zh-CN')
    const zhLaunched = await cli(zhHome, { LANG: 'en_US.UTF-8' }, '--no-open')
    assert.match(zhLaunched.stdout, /^Trees 工作台已就绪。可在网页添加项目、创建和管理会话。$/m)
    assert.match(zhLaunched.stdout, /^请在五分钟内使用一次性链接打开工作台。/m)
    assert.match(
      zhLaunched.stdout,
      /^后台继续运行。用 trees --status 查看状态，trees --stop 停止全部项目。$/m,
    )
    const zhStatus = await cli(zhHome, { LANG: 'en_US.UTF-8' }, '--status')
    assert.match(zhStatus.stdout, /· 0 个项目$/m)
    const zhStopped = await cli(zhHome, { LANG: 'en_US.UTF-8' }, '--stop')
    assert.equal(zhStopped.stdout.trim(), 'Trees 后台及全部项目已停止。')
  } finally {
    await cli(
      home,
      { LANG: 'en_US.UTF-8' },
      '--stop',
      '--data-dir',
      join(home, 'en-home', '.trees'),
    ).catch(() => {})
    await cli(
      home,
      { LANG: 'en_US.UTF-8' },
      '--stop',
      '--data-dir',
      join(home, 'zh-home', '.trees'),
    ).catch(() => {})
  }
})

test('独立前台服务的打开提示跟随终端语言，按 Ctrl+C 正常退出', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'trees-cli-single-'))
  const project = join(home, 'project')
  mkdirSync(project)
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const run = async (language: string) => {
    const child = spawn(
      process.execPath,
      [binary, project, '--read-only', '--single-workspace', '--port', '0'],
      {
        cwd: home,
        env: { HOME: home, PATH: process.env.PATH, LANG: language },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const exit = once(child, 'close')
    const lines: string[] = []
    try {
      const output = createInterface({ input: child.stdout })
      for await (const line of output) {
        lines.push(line)
        if (/stop the standalone service|停止独立服务/.test(line)) break
      }
    } finally {
      child.kill('SIGINT')
    }
    const [code] = await exit
    assert.equal(code, 0)
    return lines.join('\n')
  }
  const english = await run('en_US.UTF-8')
  assert.match(
    english,
    new RegExp(
      '^Trees · ' + realpathSync(project) + ' · Read-only \\(locked by terminal\\) · Commands off$',
      'm',
    ),
  )
  assert.match(english, /Open the workbench with this one-time link within five minutes\./)
  assert.match(english, /^http:\/\/127\.0\.0\.1:\d+\/#pair=/m)
  assert.match(english, /^Press Ctrl\+C to stop the standalone service\.$/m)

  const chinese = await run('zh_CN.UTF-8')
  assert.match(
    chinese,
    new RegExp('^Trees · ' + realpathSync(project) + ' · 只读（终端锁定） · 命令关闭$', 'm'),
  )
  assert.match(chinese, /请在五分钟内使用一次性链接打开工作台。/)
  assert.match(chinese, /^按 Ctrl\+C 停止独立服务。$/m)
})
