import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { requireThat, TreesError } from '../core/ledger.ts'
import { translate } from '../i18n/index.ts'
import type { Locale } from '../i18n/types.ts'
import { parse } from './validate.ts'

export type ChooseDirectory = (signal: AbortSignal, locale?: Locale) => Promise<string | undefined>

// The browser cannot pass any code, prompt, or starting path; only the
// interface language chooses between the bundled prompts.
// AppleScript string literals only need backslashes and double quotes escaped.
function quote(text: string) {
  return text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}
function chooseFolder(locale: Locale = 'zh-CN') {
  const prompt = quote(translate(locale, 'server.folderPicker.prompt'))
  return `try
  activate
  set picked to choose folder with prompt "${prompt}"
  return POSIX path of picked
on error number -128
  return ""
end try`
}

export const macFolderPicker: ChooseDirectory = async (signal, locale) => {
  try {
    const { stdout } = await promisify(execFile)('/usr/bin/osascript', ['-e', chooseFolder(locale)], {
      signal,
      timeout: 120000,
      maxBuffer: 32768,
      env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin' },
    })
    return stdout.replace(/\r?\n$/, '') || undefined
  } catch {
    throw new TreesError('picker_unavailable')
  }
}

export function folderPicker(choose?: ChooseDirectory) {
  let busy = false
  return async (input: unknown, signal: AbortSignal, locale?: Locale) => {
    requireThat(choose, 'picker_unavailable')
    parse(z.strictObject({ confirmed: z.literal(true) }), input)
    requireThat(!busy, 'picker_busy')
    busy = true
    try {
      return await choose(signal, locale)
    } finally {
      busy = false
    }
  }
}
