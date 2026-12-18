import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// npm also runs this hook in a source checkout, before dist exists.
const { npm_command, npm_config_global, npm_config_global_prefix: prefix } = process.env
if (
  process.platform !== 'win32' &&
  npm_command === 'install' &&
  (npm_config_global === 'true' || process.env.npm_config_location === 'global') &&
  prefix &&
  join(realpathSync(join(prefix, 'lib/node_modules')), 'trees-agent') === process.cwd() &&
  existsSync(join(homedir(), '.trees/run/control.sock'))
) {
  const { postinstall } = await import('../dist/bin/trees-agent.js')
  await postinstall()
}
