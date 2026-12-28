import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Keep this outside test/workflow. The workflow suite runs before npm ci.
export function verifyGuard(check) {
  const root = mkdtempSync(join(tmpdir(), 'trees-settings-'))
  try {
    const web = join(root, 'src/web')
    mkdirSync(web, { recursive: true })
    const write = (file, source) => writeFileSync(join(web, file), source)
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          jsx: 'preserve',
          types: [],
          allowImportingTsExtensions: true,
          noEmit: true,
        },
        include: ['src/**/*'],
      }),
    )
    write(
      'ui.tsx',
      `
      export function useSettings() { return { space: {scope:'global' as const, grant:'test'} } }
      export function useProjectSettings() { return {space:{id:'one'}} }
      export const useSite = useProjectSettings
    `,
    )
    write(
      'client.ts',
      `
      export function request(target: unknown, path: string) { return {target, path} }
      export function globalRequest(target: unknown, path: '/mcp' | '/appearance' | '/default', body?: unknown) { return request(target,path) }
      `,
    )
    write(
      'GlobalMcp.tsx',
      `
      import { useSettings } from './ui.tsx'
      import { globalRequest as send } from './client.ts'
      export function GlobalMcpSettings() { return send(useSettings().space, '/mcp') }
    `,
    )
    write(
      'Shared.tsx',
      `
      import { useProjectSettings as read } from './ui.tsx'
      export function Label() { return 'project' }
      export function Adjust() { return read().space }
    `,
    )
    write('barrel.ts', "export { Adjust as Palette, Label } from './Shared.tsx'")
    const project = `
      import { Palette } from './barrel.ts'
      export const projectSections = {access:{scope:'project', page:Palette}} as const
      export function ProjectSettings() { return projectSections }
    `
    const global = `
      import { Label } from './barrel.ts'
      import { GlobalMcpSettings } from './GlobalMcp.tsx'
      export const globalSections = {colors:{scope:'global', page:Label}, mcp:{scope:'global', page:GlobalMcpSettings}} as const
      export function Settings() { return globalSections }
    `
    write('ProjectSettings.tsx', project)
    write('Settings.tsx', global)
    assert.deepEqual(check(root), [], 'the project page may use the other export')
    write('ProjectSettings.tsx', project.replace("scope:'project',", ''))
    write(
      'Settings.tsx',
      global
        .replace('return globalSections', 'unsafe(); return globalSections')
        .replace("scope:'global',", '') +
        `
      import * as helpers from './barrel.ts'
      import { useSite as colors } from './ui.tsx'
      import { globalRequest as send, request as write } from './client.ts'
      import { useSettings } from './ui.tsx'
      function unsafe() {
        const replacement = helpers.Palette
        colors()
        replacement()
        write('one','/workspaces/access')
        send('one', '/appearance')
        send(useSettings().space, '/default', {source:'project'})
        send({scope:'global' as const, grant:'test'}, '/workspaces/access' as '/mcp')
        fetch('/v1/mcp')
      }
    `,
    )
    const failures = check(root).map((line) => line.split(' ').slice(1).join(' '))
    assert.deepEqual(failures.sort(), [
      'expected explicit scope global',
      'expected explicit scope project',
      'model default must be global',
      'project capability ui.tsx:useProjectSettings',
      'project capability ui.tsx:useSite',
      'project or unknown request target',
      'route outside global settings',
      'unverified client capability client.ts:request',
      'unverified transport fetch',
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
