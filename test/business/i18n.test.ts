import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveTerminalLocale, terminalLocale } from '../../src/i18n/environment.ts'
import {
  catalogs,
  catalogsByNamespace,
  hasMessage,
  localeNames,
  locales,
  matchLocale,
  resolveLocale,
  translate,
} from '../../src/i18n/index.ts'
import { providerLabel, setActiveLocale } from '../../src/web/locale.ts'

test('语言标签按完整标签优先、其次主语言匹配，未知语言回退英文', () => {
  assert.equal(matchLocale('zh-CN'), 'zh-CN')
  assert.equal(matchLocale('ZH_cn.UTF-8'), 'zh-CN')
  assert.equal(matchLocale('zh-Hans'), 'zh-CN')
  assert.equal(matchLocale('zh_TW.Big5'), 'zh-CN')
  assert.equal(matchLocale('en-GB'), 'en')
  assert.equal(matchLocale('en_US.UTF-8'), 'en')
  assert.equal(matchLocale('fr-FR'), undefined)
  assert.equal(resolveLocale('auto', ['fr-FR', 'zh-CN', 'en-US']), 'zh-CN')
  assert.equal(resolveLocale('auto', ['fr-FR', 'de-DE']), 'en')
  assert.equal(resolveLocale('auto', []), 'en')
})

test('显式选择始终优先于系统语言，无效值按跟随系统处理', () => {
  assert.equal(resolveLocale('en', ['zh-CN']), 'en')
  assert.equal(resolveLocale('zh-CN', ['en-US']), 'zh-CN')
  assert.equal(resolveLocale(undefined, ['zh-CN']), 'zh-CN')
  assert.equal(resolveLocale('fr' as never, ['zh-CN']), 'zh-CN')
})

test('文案插值和英文单复数按当前语言选择', () => {
  assert.equal(translate('zh-CN', 'common.records.count', { count: 3 }), '3 条记录')
  assert.equal(translate('en', 'common.records.count', { count: 1 }), '1 record')
  assert.equal(translate('en', 'common.records.count', { count: 2 }), '2 records')
  assert.equal(translate('en', 'common.context.from', { branch: 'Tests' }), 'From “Tests”')
  // Missing placeholders stay visible instead of turning into "undefined".
  assert.equal(translate('en', 'common.records.count', {}), '2 records'.replace('2', '{count}'))
  // Unknown keys fall back to the key so a missing catalog entry is easy to spot.
  assert.equal(translate('en', 'missing.key'), 'missing.key')
  assert.equal(hasMessage('common.cancel'), true)
  assert.equal(hasMessage('missing.key'), false)
})

test('每种语言覆盖相同的键，命名空间不重复且英文文案不含中文', () => {
  const namespaces = Object.entries(catalogsByNamespace)
  const seen = new Map<string, string>()
  for (const [name, catalog] of namespaces) {
    for (const key of Object.keys(catalog.en)) {
      assert.equal(seen.get(key), undefined, `${key} appears in ${seen.get(key)} and ${name}`)
      seen.set(key, name)
      assert.ok(key.startsWith(name + '.'), `${key} belongs to another namespace than ${name}`)
      assert.deepEqual(
        Object.keys(catalog.zhCN).sort(),
        Object.keys(catalog.en).sort(),
        `zh-CN keys of ${name} match en`,
      )
    }
  }
  assert.deepEqual(Object.keys(catalogs.en).sort(), Object.keys(catalogs['zh-CN']).sort())
  for (const locale of locales) {
    assert.ok(localeNames[locale].length > 0)
  }
  for (const [key, value] of Object.entries(catalogs.en)) {
    const text = typeof value === 'string' ? value : value.one + value.other
    assert.doesNotMatch(text, /[\u3400-\u9fff]/u, `English text of ${key} contains Chinese`)
  }
  // Chinese is the source language for zh-CN; it must actually differ from English.
  assert.notEqual(catalogs.en['common.cancel'], catalogs['zh-CN']['common.cancel'])
})

test('终端语言从 LC_ALL、LC_MESSAGES、LANG 依次读取，C 区域回退英文', () => {
  assert.equal(terminalLocale({ LANG: 'zh_CN.UTF-8' }), 'zh-CN')
  assert.equal(terminalLocale({ LANG: 'en_US.UTF-8' }), 'en')
  assert.equal(terminalLocale({ LANG: 'zh_CN.UTF-8', LC_MESSAGES: 'en_US.UTF-8' }), 'en')
  assert.equal(terminalLocale({ LC_ALL: 'C', LANG: 'zh_CN.UTF-8' }), 'en')
  assert.equal(terminalLocale({ LC_ALL: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8' }), 'zh-CN')
  // Saved explicit preferences override the terminal environment.
  assert.equal(resolveTerminalLocale('en', { LANG: 'zh_CN.UTF-8' }), 'en')
  assert.equal(resolveTerminalLocale('zh-CN', { LANG: 'en_US.UTF-8' }), 'zh-CN')
  assert.equal(resolveTerminalLocale('auto', { LANG: 'zh_CN.UTF-8' }), 'zh-CN')
  assert.equal(resolveTerminalLocale('auto', { LANG: 'fr_FR.UTF-8' }), 'en')
})

test('内置服务商的显示名随界面语言切换，用户自填的名称保持原样', () => {
  setActiveLocale('en')
  assert.equal(providerLabel('通义千问 · 百炼'), 'Qwen · Bailian')
  assert.equal(providerLabel('Kimi · 月之暗面'), 'Kimi · Moonshot AI')
  assert.equal(providerLabel('MiniMax 国内'), 'MiniMax (China)')
  assert.equal(providerLabel('智谱 GLM Coding Plan'), 'GLM Coding Plan')
  assert.equal(providerLabel('千问 Token Plan'), 'Qwen Token Plan')
  assert.equal(providerLabel('OpenAI'), 'OpenAI')
  assert.equal(providerLabel('公司网关'), '公司网关')
  setActiveLocale('zh-CN')
  assert.equal(providerLabel('通义千问 · 百炼'), '通义千问 · 百炼')
  assert.equal(providerLabel('千问 Token Plan'), '千问 Token Plan')
})
