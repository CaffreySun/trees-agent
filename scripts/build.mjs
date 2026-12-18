import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { build } from 'esbuild'
import { notices } from './notices.mjs'

await mkdir('dist/public', { recursive: true })
const web = await build({
  entryPoints: ['src/web/main.tsx', 'src/web/app.css'],
  entryNames: 'app',
  outdir: 'dist/public',
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
})
for (const file of ['index.html', 'icon.svg']) await copyFile('src/web/' + file, 'dist/public/' + file)

// Install the same code we checked with package-lock.json. npm ignores a
// dependency's overrides when resolving another project's dependency tree.
const cli = 'dist/bin/trees-agent.js'
const server = await build({
  entryPoints: ['src/server/cli.ts'],
  outfile: cli,
  bundle: true,
  // Omit ordinary source comments from the distributed CLI while retaining legal notices.
  minifyWhitespace: true,
  legalComments: 'eof',
  format: 'esm',
  target: 'node24',
  platform: 'node',
  metafile: true,
  // CommonJS dependencies can require Node built-ins. Keep optional native
  // accelerators out of the bundle and never look them up in a parent folder.
  banner: {
    js: `const require = id => {
      const builtin = process.getBuiltinModule(id)
      if (builtin === undefined) throw new Error('Module not bundled: ' + id)
      return builtin
    }`,
  },
})
for (const { path } of server.metafile.outputs[cli].imports) {
  if (!isBuiltin(path) && !['supports-color', 'bufferutil', 'utf-8-validate'].includes(path))
    throw new Error('Unexpected external dependency: ' + path)
}
await chmod(cli, 0o755)
await writeFile('dist/THIRD-PARTY-NOTICES.txt', notices(web.metafile, server.metafile))
