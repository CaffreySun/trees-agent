import { relative, resolve, sep } from 'node:path'
import { isTypeNode, SyntaxKind as K, skipOuterExpressions } from 'typescript/unstable/ast'
import { API, SymbolFlags, TypeFlags } from 'typescript/unstable/sync'
import { verifyGuard } from '../test/settings/guard.mjs'

// Scope follows the owner of a value, even through re-exports and local aliases.
// Other exports of a shared module may legitimately work with projects.
const projectCapabilities = new Set([
  'ui.tsx:useSite',
  'ui.tsx:SiteContext',
  'ui.tsx:useTree',
  'ui.tsx:TreeContext',
  'ui.tsx:useProjectSettings',
  'ui.tsx:ProjectSettingsContext',
  'live.ts:useDirectory',
  'live.ts:useSnapshot',
  'ProjectSettings.tsx:ProjectSettings',
  'ProjectSettings.tsx:projectSections',
  'Projects.tsx:ProjectAccess',
  'Mcp.tsx:McpSettings',
  'plugins/ProjectPluginSettings.tsx:ProjectPluginSettings',
])
const globalFields = new Set(['space', 'online', 'refresh', 'preview', 'applied', 'appliedLanguage'])

function check(root) {
  const api = new API()
  try {
    const config = resolve(root, 'tsconfig.json')
    const snapshot = api.updateSnapshot({ openProjects: [config] })
    const { checker, program } = snapshot.getProject(config)
    const web = resolve(root, 'src/web')
    const path = (file) => relative(web, file.fileName).split(sep).join('/')
    const errors = new Set()
    function report(node, message) {
      const file = node.getSourceFile()
      const { line } = file.getLineAndCharacterOfPosition(node.getStart())
      errors.add(path(file) + ':' + (line + 1) + ' ' + message)
    }
    function exported(file, name) {
      const source = program.getSourceFile(resolve(web, file))
      const symbol = source && checker.getSymbolAtLocation(source)
      const decl = symbol && checker.getMemberInModuleExports(symbol, name)?.valueDeclaration?.resolve()
      if (!decl) errors.add(file + ' missing export ' + name)
      return decl
    }
    function sections(scope, file) {
      const registry = exported(file, scope + 'Sections')
      if (!registry) return
      const list = registry.initializer && skipOuterExpressions(registry.initializer)
      const items = list?.properties?.map((p) => p.initializer)
      if (!items?.length) report(registry, 'expected a non-empty ' + scope + ' registry')
      for (const item of items ?? []) {
        const properties = item && skipOuterExpressions(item).properties
        const key = properties?.find((p) => p.name?.text === 'scope')
        if (
          key?.initializer?.kind !== K.StringLiteral ||
          key.initializer.text !== scope ||
          properties.some((p) => p.kind === K.SpreadAssignment)
        )
          report(item ?? registry, 'expected explicit scope ' + scope)
      }
      return registry
    }
    const global = sections('global', 'Settings.tsx')
    const project = sections('project', 'ProjectSettings.tsx')
    const panel = exported('ProjectSettings.tsx', 'ProjectSettings')
    const projectHook = exported('ui.tsx', 'useProjectSettings')
    const hook = exported('ui.tsx', 'useSettings')
    const setting = exported('Settings.tsx', 'Settings')
    const mcp = exported('GlobalMcp.tsx', 'GlobalMcpSettings')
    const client = exported('client.ts', 'globalRequest')
    const routes = client && checker.getParameterType(checker.getSignatureFromDeclaration(client), 1)
    const property = (type, key) => {
      const prop = type && checker.getPropertyOfType(type, key)
      return prop && checker.getTypeOfSymbol(prop)
    }
    const globalTarget = (type) =>
      property(type, 'scope')?.value === 'global' && !!property(type, 'grant') && !property(type, 'id')
    if (projectHook) {
      const result = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(projectHook))
      if (!property(property(result, 'space'), 'id'))
        report(projectHook, 'useProjectSettings needs an explicit project')
    }
    if (hook) {
      const result = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(hook))
      if (
        !globalTarget(property(result, 'space')) ||
        checker.getPropertiesOfType(result).some((field) => !globalFields.has(field.name))
      )
        report(hook, 'useSettings must expose only global settings')
    }
    function checkRequest(ref) {
      const callee = ref.parent.kind === K.PropertyAccessExpression ? ref.parent : ref
      const call = callee.parent
      if (call.kind !== K.CallExpression || call.expression !== callee || call.arguments.length < 2)
        return report(ref, 'request must be called with a checked global target')
      const [target, route, body] = call.arguments
      if (!globalTarget(checker.getTypeAtLocation(skipOuterExpressions(target))))
        report(target, 'project or unknown request target')
      const routeType = checker.getTypeAtLocation(skipOuterExpressions(route))
      if (!routes || routeType.flags & TypeFlags.Any || !checker.isTypeAssignableTo(routeType, routes))
        report(route, 'route outside global settings')
      if (routeType.value === '/default') {
        const source = body?.properties?.find((p) => p.name?.text === 'source')?.initializer
        if (!source || checker.getTypeAtLocation(source).value !== 'global')
          report(route, 'model default must be global')
      }
      if (routeType.value === '/plugins' && body) {
        const payload = checker.getTypeAtLocation(skipOuterExpressions(body))
        if (!(payload.flags & TypeFlags.Undefined) && property(payload, 'scope')?.value !== 'global')
          report(body, 'plugin change must be global')
      }
    }

    function references(decl, global) {
      const refs = []
      function walk(node) {
        if (isTypeNode(node)) return
        if (node.kind === K.Identifier) refs.push(node)
        if (global && node.kind === K.ImportKeyword) report(node, 'unverified dynamic import')
        node.forEachChild(walk)
      }
      walk(decl)
      const symbols = checker.getSymbolAtLocation(refs)
      return refs.map((ref, i) => [ref, symbols[i]])
    }
    const visited = new Set()
    const modules = new Set()
    function visit(decl) {
      if (!decl || visited.has(decl)) return
      visited.add(decl)
      const source = decl.getSourceFile()
      if (!modules.has(source)) {
        modules.add(source)
        for (const statement of source.statements) {
          if (statement.kind === K.ExpressionStatement) visit(statement)
          if (statement.kind === K.ImportDeclaration && !statement.importClause)
            report(statement, 'unverified side-effect import')
        }
      }
      for (const [ref, original] of references(decl, true)) {
        let symbol = original
        if (ref.parent.kind === K.ShorthandPropertyAssignment)
          symbol = checker.getShorthandAssignmentValueSymbol(ref.parent)
        if (symbol?.flags & SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
        const handle = symbol?.valueDeclaration
        if (!handle) continue
        if (handle.path.endsWith('.d.ts')) {
          if (['fetch', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'require'].includes(symbol.name))
            report(ref, 'unverified transport ' + symbol.name)
          continue
        }
        const target = handle.resolve()
        const file = path(target.getSourceFile())
        const origin = file + ':' + symbol.name
        if (projectCapabilities.has(origin)) {
          report(ref, 'project capability ' + origin)
          continue
        }
        if (target.kind === K.SourceFile) {
          if (ref.parent.kind !== K.PropertyAccessExpression) report(ref, 'unverified module access')
          continue
        }
        if (file === 'client.ts') {
          if (symbol.name === 'globalRequest') checkRequest(ref)
          else if (!['Fault', 'describe', 'browserLogin', 'disconnect'].includes(symbol.name))
            report(ref, 'unverified client capability ' + origin)
          continue
        }
        // A binding may be destructured from an object created in another file.
        // Follow the enclosing declaration, including its initializer.
        if (target.kind === K.BindingElement) {
          let owner = target.parent
          while (owner.parent && owner.kind !== K.VariableDeclaration) owner = owner.parent
          if (owner.kind === K.VariableDeclaration) visit(owner)
        } else if (target.parent.kind === K.SourceFile || target.kind === K.VariableDeclaration)
          visit(target)
      }
    }
    visit(setting)
    for (const decl of [global, hook, mcp]) {
      if (decl && !visited.has(decl)) report(decl, 'unreachable from Settings')
    }
    if (
      panel &&
      project &&
      !references(panel, false).some(([, s]) => s?.valueDeclaration?.resolve() === project)
    )
      report(project, 'unreachable from ProjectSettings')
    return [...errors]
  } finally {
    api.close()
  }
}

verifyGuard(check)
const errors = check(process.cwd())
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else console.log('Settings scopes and global dependencies verified')
