import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { DAEMON_LAYERS, PLATFORMS } from './oxlint-boundaries.mjs'

// The tenancy and i18n guards run through Oxlint's JS plugin support, which its semver does not cover, so plant violations and require the reports.
const root = resolve(import.meta.dirname, '..')
const RULE = 'eslint-js(no-restricted-syntax)'
const CP = 'packages/control-plane/src'
const WEB = 'packages/web/src'
const DAEMON = 'packages/daemon/src'

const read = `declare const repo: { getUnscoped(id: string): unknown; get(id: string): unknown }
export const direct = repo.getUnscoped('a')
export const optional = repo?.getUnscoped('b')
export const fenced = repo.get('c')
// oxlint-disable-next-line eslint-js/no-restricted-syntax -- a justified exemption
export const exempt = repo.getUnscoped('d')
`
const copy = `export const Probe = () => (
  <div title="Hello" data-kind="ignored">
    Visible text
  </div>
)
`

// Each probe file maps to the boundary reports it must give, as `rule:line`; an empty list is an import the rules allow.
const boundaries = {
  'packages/protocol/src/low.ts': [`import '@agentconnect.md/connection'`, ['package-direction:1']],
  'packages/connection/src/high.ts': [`import '@agentconnect.md/protocol'`, []],
  'packages/relay/src/app.ts': [
    `import type { A } from '@agentconnect.md/daemon'\nimport '../../daemon/src/log.js'\nimport '@agentconnect.md/protocol'`,
    ['package-direction:1', 'package-direction:2']
  ],
  'packages/relay/src/app.test.ts': [`import '@agentconnect.md/daemon'`, []],
  'packages/setup/src/app.ts': [`import '@agentconnect.md/control-plane'`, []],
  [`${DAEMON}/session/core.ts`]: [
    `import { a } from '../acp/a.js'
import type { B } from '../acp/b.js'
import { type C } from '../acp/c.js'
import { d } from '../platforms/contract.js'
import { e } from '../config/e.js'
import { f } from '../store/f.js'
export { g } from '../runtimes/g.js'
export const h = () => import('../shim/h.js')
export const i = [a, d, e, f] as unknown as [B, C]`,
    ['layer-direction:1', 'layer-direction:7', 'layer-direction:8']
  ],
  [`${DAEMON}/platforms/slack/adapter.ts`]: [
    `import '../../session/core.js'\nimport '../../config/e.js'\nimport '../contract.js'\nimport '../../slack/connection.js'`,
    ['layer-direction:1']
  ],
  [`${DAEMON}/platforms/telegram/card.ts`]: [`import '../slack/card.js'`, ['platform-import:1']],
  [`${DAEMON}/platforms/registry.ts`]: [`import './slack/module.js'`, []],
  [`${DAEMON}/config/infra.ts`]: [
    `import '../session/core.js'\nimport '../acp/a.js'\nimport '../lock.js'`,
    ['layer-direction:1', 'layer-direction:2']
  ],
  [`${DAEMON}/daemon.ts`]: [`import './platforms/slack/module.js'\nimport './session/core.js'`, []],
  [`${CP}/orchestrator/names.ts`]: [
    `declare const bot: { platform?: string } | undefined
export const a = bot?.platform === 'slack'
export const b = 'qq' !== bot!.platform
export const c = bot?.platform === 'webchat'
export const d = (platform: string) => {
  switch (platform) {
    case 'discord':
      return 1
    default:
      return 0
  }
}`,
    ['platform-name:2', 'platform-name:3', 'platform-name:7']
  ],
  [`${CP}/platforms/slack/names.ts`]: [`export const a = (platform: string) => platform === 'slack'`, []],
  [`${WEB}/lib/alias.ts`]: [`import '@/components/console/platforms/slack/module'`, ['platform-import:1']]
}

let dir
let reports
let boundaryReports

before(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ac-lint-guards-')))
  copyFileSync(join(root, 'oxlint.config.mts'), join(dir, 'oxlint.config.mts'))
  mkdirSync(join(dir, 'scripts'))
  copyFileSync(join(root, 'scripts', 'oxlint-boundaries.mjs'), join(dir, 'scripts', 'oxlint-boundaries.mjs'))
  symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'junction')
  const files = {
    [`${CP}/http/routes/probe.ts`]: read,
    [`${CP}/http/mcp/probe.ts`]: read,
    [`${CP}/ws/handlers/probe.ts`]: read,
    [`${CP}/orchestrator/probe.ts`]: read,
    [`${WEB}/components/Probe.tsx`]: copy,
    [`${WEB}/components/Probe.test.tsx`]: copy,
    [`${WEB}/components/console/Probe.tsx`]: copy,
    [`${WEB}/app/Probe.tsx`]: copy,
    ...Object.fromEntries(Object.entries(boundaries).map(([file, [text]]) => [file, `${text}\n`]))
  }
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  const bin = join(root, 'node_modules', 'oxlint', 'bin', 'oxlint')
  const run = spawnSync(process.execPath, [bin, '-f', 'json', 'packages'], { cwd: dir, encoding: 'utf8' })
  assert.ok(run.stdout.trimStart().startsWith('{'), `oxlint did not run: ${run.stdout}${run.stderr}`)
  reports = {}
  boundaryReports = {}
  for (const { code, filename, severity, labels } of JSON.parse(run.stdout).diagnostics) {
    const file = relative(dir, resolve(dir, filename)).replaceAll('\\', '/')
    const boundary = /^boundaries\((.+)\)$/.exec(code)?.[1]
    if (boundary) (boundaryReports[file] ??= []).push(`${boundary}:${labels[0].span.line}`)
    if (code !== RULE) continue
    ;(reports[file] ??= []).push(`${severity}:${labels[0].span.line}`)
  }
  for (const lines of [...Object.values(reports), ...Object.values(boundaryReports)]) lines.sort()
})

after(() => rmSync(dir, { recursive: true, force: true }))

test('an unscoped read on the HTTP, MCP or WS surface is an error unless exempted inline', () => {
  for (const surface of ['http/routes', 'http/mcp', 'ws/handlers']) {
    assert.deepEqual(reports[`${CP}/${surface}/probe.ts`], ['error:2', 'error:3'], surface)
  }
  assert.equal(reports[`${CP}/orchestrator/probe.ts`], undefined)
})

test('hardcoded JSX copy is reported outside the allowlisted trees', () => {
  assert.deepEqual(reports[`${WEB}/components/Probe.tsx`], ['warning:2', 'warning:2'])
  for (const file of ['components/Probe.test.tsx', 'components/console/Probe.tsx', 'app/Probe.tsx']) {
    assert.equal(reports[`${WEB}/${file}`], undefined, file)
  }
})

test('a wrong-way import or a platform name outside its folder is reported, and an allowed one is not', () => {
  for (const [file, [, expected]] of Object.entries(boundaries)) {
    assert.deepEqual(boundaryReports[file] ?? [], expected, file)
  }
})

test('every top-level entry of the daemon source has one layer', () => {
  const listed = Object.values(DAEMON_LAYERS).flat()
  assert.deepEqual(listed.toSorted(), readdirSync(join(root, DAEMON)).toSorted())
})

test('every chat platform with a folder is in the platform list', () => {
  const folders = [DAEMON, CP].flatMap((host) =>
    readdirSync(join(root, host, 'platforms'), { withFileTypes: true }).filter((entry) => entry.isDirectory())
  )
  const ids = folders.map((entry) => entry.name).filter((name) => name !== 'github')
  assert.deepEqual([...new Set(ids)].toSorted(), PLATFORMS)
})
