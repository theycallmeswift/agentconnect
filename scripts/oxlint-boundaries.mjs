// Import-direction and platform-folder rules, as an Oxlint JS plugin. Known violations sit in `oxlint-suppressions.json`.
import { dirname, join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

/** Shared packages, lowest first: each may import only the ones before it. Every other package is an app. */
const SHARED_PACKAGES = [
  'protocol',
  'object-store',
  'observability',
  'message',
  'activation-policy',
  'connection',
  'k8s-client'
]

/** The only apps another app may import, by importer. */
const APP_IMPORTS = { setup: ['control-plane'], 'ee-control-plane': ['control-plane'] }

/** Chat platform ids. Webchat is core-owned and code hosts are not chat platforms, so neither is listed. */
export const PLATFORMS = [
  'dingtalk',
  'discord',
  'email',
  'feishu',
  'googlechat',
  'linear',
  'mattermost',
  'msteams',
  'qq',
  'slack',
  'telegram',
  'wechat',
  'wecom'
]

/** The layer of each top-level entry of `packages/daemon/src`. An `undecided` or `wiring` entry is checked in neither direction. */
export const DAEMON_LAYERS = {
  core: [
    'agents',
    'artifacts',
    'assistant',
    'auto-session',
    'capability',
    'collab',
    'commands',
    'computer',
    'decisions',
    'dream',
    'handbook',
    'images',
    'notes',
    'permissions',
    'reconciler',
    'router',
    'session',
    'skills',
    'workspace'
  ],
  adapter: [
    'acp',
    'ahp',
    'azure-devops',
    'codehost',
    'discord',
    'execution',
    'feishu',
    'gitea',
    'github',
    'gitlab',
    'k8s',
    'launch',
    'microsandbox',
    'platforms',
    'remote',
    'runtime-defs',
    'runtimes',
    'shim',
    'slack',
    'telegram',
    'webchat'
  ],
  infrastructure: [
    'bootstrap-upgrade.ts',
    'config',
    'lifecycle',
    'lock.ts',
    'log.ts',
    'metrics',
    'observability.ts',
    'paths.ts',
    'prepare-upgrade.ts',
    'readiness.ts',
    'release-image.ts',
    'version.ts',
    'wire-slice.ts'
  ],
  wiring: ['cli', 'daemon.ts', 'index.ts'],
  undecided: [
    'agent-channel',
    'cp',
    'credential-proxy',
    'daemon',
    'evaluation',
    'fs',
    'gitcred',
    'key-server',
    'mcp',
    'meetings',
    'memory',
    'messages',
    'scheduler',
    'session-admission.ts',
    'source-cache',
    'speech',
    'store',
    'tool-schema',
    'usage'
  ]
}

const FORBIDDEN_LAYERS = { core: ['adapter'], adapter: ['core'], infrastructure: ['core', 'adapter'] }

/** Files through which core may use an adapter. */
const CONTRACT = /\/(?:contract|read-ports)\.ts$/

/** Composition roots and the files beside the platform folders, such as `registry.ts`, connect platforms by design. */
const CONNECTS_PLATFORMS = /^packages\/[^/]+\/src\/(?:daemon|container|index)\.ts$|\/platforms\/[^/]+$/

const layerOf = new Map(Object.entries(DAEMON_LAYERS).flatMap(([layer, names]) => names.map((name) => [name, layer])))
const daemonLayer = (path) => layerOf.get(/^packages\/daemon\/src\/([^/]+)/.exec(path)?.[1])
const packageOf = (path) => /^packages\/([^/]+)\//.exec(path)?.[1]
const platformOf = (path) =>
  path
    .split('/')
    .slice(0, -1)
    .find((segment) => PLATFORMS.includes(segment))

const pathOf = (context) => relative(root, context.filename).replaceAll('\\', '/')

/** The repo path a specifier names, with `.js` read as `.ts`, or undefined for a package. */
function targetOf(from, specifier) {
  const base = specifier.startsWith('@/') ? join('packages/web/src', specifier.slice(2)) : undefined
  if (!base && !/^\.\.?(?:\/|$)/.test(specifier)) return undefined
  return (base ?? join(dirname(from), specifier)).replaceAll('\\', '/').replace(/\.js$/, '.ts')
}

/** Whether a declaration imports or re-exports types alone, which the compiler erases. */
function isTypeOnly(node) {
  if (node.importKind === 'type' || node.exportKind === 'type') return true
  const names = node.specifiers ?? []
  return names.length > 0 && names.every((name) => name.importKind === 'type' || name.exportKind === 'type')
}

/** A rule over every static import, re-export and literal `import()`; `check` returns a message for a violation. */
function importRule(check) {
  return {
    create(context) {
      const from = pathOf(context)
      const visit = (node) => {
        if (typeof node.source?.value !== 'string') return
        const message = check({ from, specifier: node.source.value, typeOnly: isTypeOnly(node) })
        if (message) context.report({ node, message })
      }
      return {
        ImportDeclaration: visit,
        ExportNamedDeclaration: visit,
        ExportAllDeclaration: visit,
        ImportExpression: visit
      }
    }
  }
}

const packageDirection = importRule(({ from, specifier }) => {
  const importer = packageOf(from)
  const target = targetOf(from, specifier)
  if (target) {
    if (packageOf(target) === importer) return undefined
    return `Import another package by its name, not by a relative path.`
  }
  const imported = /^@agentconnect\.md\/([^/]+)/.exec(specifier)?.[1]
  if (!imported || imported === importer || APP_IMPORTS[importer]?.includes(imported)) return undefined
  const rank = SHARED_PACKAGES.indexOf(imported)
  if (rank === -1)
    return `\`${imported}\` is an app, so \`${importer}\` may not import it. Move shared code to a shared package.`
  const own = SHARED_PACKAGES.indexOf(importer)
  if (own !== -1 && rank > own)
    return `The shared package \`${importer}\` sits below \`${imported}\`, so it may not import it.`
  return undefined
})

const layerDirection = importRule(({ from, specifier, typeOnly }) => {
  const target = targetOf(from, specifier)
  if (!target || typeOnly) return undefined
  const importer = daemonLayer(from)
  const imported = daemonLayer(target)
  if (!FORBIDDEN_LAYERS[importer]?.includes(imported)) return undefined
  if (importer === 'core' && CONTRACT.test(target)) return undefined
  const fix = importer === 'core' ? 'Use the adapter through its contract' : 'Pass what it needs in from the wiring'
  return `Wrong-way import: ${importer} may not import ${imported}. ${fix}, or move the shared code down.`
})

const platformImport = importRule(({ from, specifier, typeOnly }) => {
  const target = targetOf(from, specifier)
  const platform = target && platformOf(target)
  if (!platform || typeOnly || platformOf(from) === platform || CONNECTS_PLATFORMS.test(from)) return undefined
  return `Only ${platform} code may import from a ${platform} folder. Read the platform registry or contract instead.`
})

/** The last name of `a`, `a.b` or `a?.b`. */
function nameOf(node) {
  if (node.type === 'ChainExpression' || node.type === 'TSNonNullExpression') return nameOf(node.expression)
  return node.type === 'MemberExpression' ? node.property.name : node.name
}

const platformName = {
  create(context) {
    const from = pathOf(context)
    if (platformOf(from) || from.includes('/platforms/')) return {}
    const isPlatform = (node) => /platform$/i.test(nameOf(node) ?? '')
    const check = (node, subject, literal) => {
      if (!isPlatform(subject) || !PLATFORMS.includes(literal?.value)) return
      const message = `Only ${literal.value} code may check for '${literal.value}' by name. Read a manifest field, capability or registry entry instead.`
      context.report({ node, message })
    }
    return {
      BinaryExpression(node) {
        if (!/^[!=]==?$/.test(node.operator)) return
        check(node, node.left, node.right)
        check(node, node.right, node.left)
      },
      SwitchStatement(node) {
        for (const branch of node.cases) check(branch, node.discriminant, branch.test)
      }
    }
  }
}

export default {
  meta: { name: 'boundaries' },
  rules: {
    'package-direction': packageDirection,
    'layer-direction': layerDirection,
    'platform-import': platformImport,
    'platform-name': platformName
  }
}
