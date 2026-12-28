import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Daemon } from '../src/daemon.js'
import { agentHostKey } from '../src/acp/host-key.js'
import type { TextPasses } from '../src/daemon/text-pass.js'

// The commit-message pass (webchat-side-panels.md §5.1) inside a real daemon with a stub ACP host: its text is
// collected, and nothing of it reaches a store row, the command list or the idle clock. See also text-pass.test.ts.

const AGENT = 'bot-a'
const roots: string[] = []

// What claude-agent-acp advertises for the pass's empty temp cwd: user and plugin skills survive a
// cwd change, the agent's project skills do not.
const ADVERTISEMENT = {
  sessionUpdate: 'available_commands_update',
  availableCommands: [{ name: 'superpowers:brainstorming', description: 'Explore intent (user)' }]
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function scaffold(): string {
  const root = mkdtempSync(join(tmpdir(), 'ac-commitmsg-'))
  roots.push(root)
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({
      version: 1,
      controlPlane: { enabled: false },
      runtimes: { 'arbitrary-acp': { command: 'node', args: ['unused'] } }
    })
  )
  const adir = join(root, 'agents', AGENT)
  mkdirSync(adir, { recursive: true })
  writeFileSync(
    join(adir, 'agent.json'),
    JSON.stringify({
      id: AGENT,
      name: AGENT,
      status: 'active',
      runtime: 'arbitrary-acp',
      builtin: true,
      workspace: { mode: 'from-scratch', path: join(adir, 'workspace') },
      integrations: [],
      output: { mode: 'medium' }
    })
  )
  return root
}

interface HostStub {
  newSession: ReturnType<typeof vi.fn>
  prompt: ReturnType<typeof vi.fn>
  discardSession: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  setSessionPermissionMode: ReturnType<typeof vi.fn>
  usesMetaSystemPrompt: () => boolean
  permissionModeOptions: (sessionId?: string) => { modes: string[] } | null
}

/** One warm host stub whose `prompt` streams `chunks` through the daemon's real `onAcpUpdate`. */
function stubHost(
  daemon: Daemon,
  opts: {
    chunks?: string[]
    stopReason?: string
    /** A runtime that answers only when it is canceled — i.e. one that honours `session/cancel`. */
    awaitCancel?: boolean
    /** A runtime that advertises its slash commands the way a real adapter does — see below. */
    advertise?: boolean
  } = {}
): { host: HostStub; factory: ReturnType<typeof vi.fn> } {
  let seq = 0
  const sessions = new Set<string>()
  let canceled!: () => void
  const host: HostStub = {
    usesMetaSystemPrompt: () => false,
    permissionModeOptions: (sessionId?: string) =>
      sessionId && sessions.has(sessionId) ? { modes: ['read-only'] } : null,
    setSessionPermissionMode: vi.fn(async () => {
      // A real `session/set_mode` is a round-trip, not a microtask. Deferring it by a macrotask is
      // what lets the advertisement below overtake anything registered after this await.
      if (opts.advertise) await new Promise((resolve) => setTimeout(resolve, 0))
      return true
    }),
    newSession: vi.fn(async () => {
      const id = `sess-${++seq}`
      sessions.add(id)
      // claude-agent-acp advertises its commands on a timer right after the session/new response —
      // outside any turn, and before the pass registers its collector.
      if (opts.advertise) {
        setTimeout(() => {
          ;(daemon as never as { onAcpUpdate(a: string, s: string, u: unknown): void }).onAcpUpdate(
            AGENT,
            id,
            ADVERTISEMENT
          )
        }, 0)
      }
      return id
    }),
    prompt: vi.fn(async (sessionId: string) => {
      for (const text of opts.chunks ?? []) {
        // Exactly the path a real adapter takes, so the collector interception is what is under test.
        ;(daemon as never as { onAcpUpdate(a: string, s: string, u: unknown): void }).onAcpUpdate(AGENT, sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text }
        })
      }
      if (opts.awaitCancel) await new Promise<void>((resolve) => (canceled = resolve))
      return { stopReason: opts.stopReason ?? 'end_turn' }
    }),
    discardSession: vi.fn((sessionId: string) => sessions.delete(sessionId)),
    cancel: vi.fn(async () => canceled?.()),
    hasSession: () => true,
    start: async () => {},
    stop: async () => {},
    modelOptions: () => null
  } as never as HostStub
  return { host, factory: vi.fn(() => host as never) }
}

async function withDaemon(
  opts: Parameters<typeof stubHost>[1],
  body: (daemon: Daemon, host: HostStub, factory: ReturnType<typeof vi.fn>) => Promise<void>
): Promise<void> {
  const root = scaffold()
  // The stub needs the daemon (its `prompt` streams through the real `onAcpUpdate`) and the daemon
  // needs the stub, so the factory closes over a holder filled in right after construction.
  const holder: { stub?: { host: HostStub; factory: ReturnType<typeof vi.fn> } } = {}
  const daemon = new Daemon({ root, hostFactory: (() => holder.stub!.host) as never })
  const stub = stubHost(daemon, opts)
  holder.stub = stub
  await daemon.start()
  try {
    await body(daemon, stub.host, stub.factory)
  } finally {
    await daemon.stop().catch(() => {})
    // The pass's throwaway cwd lives under the OS temp dir for the agent's whole host lifetime (the
    // same shape distillation uses), so a test reclaims it rather than leaving one per run behind.
    for (const dir of textPasses(daemon).dirs.values()) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

const textPasses = (daemon: Daemon) => (daemon as never as { textPasses: TextPasses }).textPasses

const request = (signal = new AbortController().signal) => ({
  purpose: 'commit-message',
  agentId: AGENT,
  systemPrompt: 'SYSTEM-POLICY',
  prompt: 'DIFF-PROMPT',
  signal
})

const pass = (daemon: Daemon, signal?: AbortSignal) => textPasses(daemon).run(request(signal))

describe('the commit-message pass in the daemon', () => {
  it('leaves no session row, no transcript and no live collector behind', async () => {
    await withDaemon({ chunks: ['fix: quiet'] }, async (daemon) => {
      const inner = daemon as never as Record<string, any>
      expect(await pass(daemon)).toEqual({ output: 'fix: quiet', stopReason: 'end_turn' })
      // The whole point of the collector: the turn never becomes a session, so nothing is delivered,
      // recorded or billed to a session row.
      expect(await inner.store.getSessionByAcpIdForAgent(AGENT, 'sess-1')).toBeUndefined()
      expect(inner.memoryExtractionCollectors.size).toBe(0)
      // …but the tombstone stays until the host stops, because an adapter can still emit late.
      // The key shape is daemon-private (`pendingTurnKey`), so match on its contents.
      expect([...inner.memoryExtractionQuarantines.keys()]).toEqual([JSON.stringify([AGENT, 'sess-1'])])
      // A second press replaces it rather than adding one, so presses cannot accumulate entries.
      await pass(daemon)
      expect([...inner.memoryExtractionQuarantines.keys()]).toEqual([JSON.stringify([AGENT, 'sess-2'])])
    })
  })

  it('keeps its throwaway cwd out of the command list the console reports for the agent', async () => {
    // The pass's session belongs to the agent's warm host, so host ownership alone would take this
    // advertisement and truncate the agent's `/` picker to the skills a temp dir has (#1310 review).
    await withDaemon({ advertise: true, chunks: ['fix: quiet'] }, async (daemon, host) => {
      const inner = daemon as never as Record<string, any>
      await pass(daemon)
      expect(host.newSession).toHaveBeenCalledTimes(1)
      expect(inner.runtimeCommands.get(AGENT)).toEqual({ reported: false, commands: [] })
      // …and the pass leaves no entry behind, because the session it registered is discarded.
      expect(inner.internalPassSessions.size).toBe(0)

      // An ordinary chat session on that same host still reports.
      await inner.onAcpUpdate(AGENT, 'chat-1', ADVERTISEMENT)
      expect(inner.runtimeCommands.get(AGENT).sessionId).toBe('chat-1')
    })
  })

  // No session row records a press, so the console's seam holds the warm host against the idle reaper for it (k8s-daemon-pool §4).
  it('holds the warm host for a press through the console seam until it settles, then restarts its clock', async () => {
    await withDaemon({ awaitCancel: true, stopReason: 'cancelled' }, async (daemon, host) => {
      const inner = daemon as never as Record<string, any>
      const owner = agentHostKey(AGENT)
      const abort = new AbortController()
      const seam = inner.cpClientDepsHost('/unused', 'wss://cp.example.test', () => {})
      const pending = seam.runCommitMessagePass(AGENT, 'SYSTEM-POLICY', 'DIFF-PROMPT', abort.signal)
      while (host.prompt.mock.calls.length === 0) await new Promise((resolve) => setImmediate(resolve))
      expect(inner.hostPasses.holds(owner, Date.now(), 60_000)).toBe(true)
      expect(inner.hostPasses.settledAt(owner)).toBeUndefined()
      abort.abort()
      await pending
      expect(inner.hostPasses.holds(owner, Date.now(), 60_000)).toBe(false)
      expect(inner.hostPasses.settledAt(owner)).toBeTypeOf('number')
    })
  })
})
