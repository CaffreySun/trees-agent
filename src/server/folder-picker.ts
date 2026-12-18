import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { requireThat, TreesError } from '../core/ledger.ts'
import { parse } from './validate.ts'

export type ChooseDirectory = (signal: AbortSignal) => Promise<string | undefined>

// Keep the script fixed. The browser cannot pass any code, prompt, or starting path.
const chooseFolder = `try
  activate
  set picked to choose folder with prompt "Trees · 选择项目文件夹，返回工作台后确认打开"
  return POSIX path of picked
on error number -128
  return ""
end try`

export const macFolderPicker: ChooseDirectory = async (signal) => {
  try {
    const { stdout } = await promisify(execFile)('/usr/bin/osascript', ['-e', chooseFolder], {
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
  return async (input: unknown, signal: AbortSignal) => {
    requireThat(choose, 'picker_unavailable')
    parse(z.strictObject({ confirmed: z.literal(true) }), input)
    requireThat(!busy, 'picker_busy')
    busy = true
    try {
      return await choose(signal)
    } finally {
      busy = false
    }
  }
}
