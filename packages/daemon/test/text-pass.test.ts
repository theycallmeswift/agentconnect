import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentHostKey, sessionHostKey, type HostKey } from '../src/acp/host-key.js'
import { TextPassOutput } from '../src/daemon/text-pass-output.js'
import { TextPasses, type PassPrompt, type TextPassDaemon, type TextPassRequest } from '../src/daemon/text-pass.js'
import { pendingTurnKey, type MemoryExtractionCollector } from '../src/daemon/turn-types.js'
import { InternalPassSessions } from '../src/runtimes/runtime-commands.js'

const AGENT = 'bot-a'
const WARM_HOST = agentHostKey(AGENT)
const OWN_HOST = sessionHostKey(AGENT, 'internal:commit:bot-a:1')

interface Runtime {
  answer?: string[]
  modes?: string[]
  acceptsMode?: boolean
  takesSystemPrompt?: boolean
  /** Whether each pass gets a host of its own instead of the agent's warm one. */
  modelSessions?: boolean
  /** What the runtime does with the prompt; it answers by default. */
  onPrompt?: (prompt: PassPrompt) => Promise<{ stopReason: string }>
}

const running: TextPasses[] = []

afterEach(() => {
  for (const passes of running.splice(0)) for (const dir of passes.dirs.values()) rmSync(dir, { recursive: true })
})

/** Text passes over a fake runtime that streams `answer` for every prompt. */
function setup({
  answer = ['fix: x'],
  modes = ['default', 'plan'],
  acceptsMode = true,
  takesSystemPrompt = false,
  modelSessions = false,
  onPrompt = async () => ({ stopReason: 'end_turn' })
}: Runtime = {}) {
  let opened = 0
  const host = {
    usesMetaSystemPrompt: () => takesSystemPrompt,
    newSession: vi.fn(async (..._args: unknown[]) => `sess-${++opened}`),
    // Modes are known only for a session that exists, as on a host that has just started.
    permissionModeOptions: (sessionId?: string) => (sessionId === `sess-${opened}` ? { modes } : null),
    setSessionPermissionMode: vi.fn(async () => acceptsMode),
    discardSession: vi.fn(),
    cancel: vi.fn(async () => {})
  }

  const hostKey: HostKey = modelSessions ? OWN_HOST : WARM_HOST
  const collectors = new Map<string, MemoryExtractionCollector>()
  const quarantines = new Map<string, string>()
  const prompt = vi.fn(async (request: PassPrompt) => {
    collectors.get(pendingTurnKey(hostKey, request.sessionId))!.chunks.push(...answer)
    return onPrompt(request)
  })
  const release = vi.fn(async () => {})
  const passes = new TextPasses({
    agent: (agentId: string) => (agentId === AGENT ? { runtime: 'claude' } : undefined),
    modelSessions: () => ({ enabled: modelSessions, ensure: async () => ({ host, hostKey }), release }),
    ensureHost: async () => host,
    internalSessions: new InternalPassSessions(),
    output: new TextPassOutput(collectors, quarantines),
    readOnlyMode: (_runtime: string, offered: string[]) => offered.find((mode) => mode === 'plan'),
    writeConfigFiles: () => {},
    prompt,
    debug: () => {}
  } as unknown as TextPassDaemon)
  running.push(passes)

  return { passes, host, prompt, collectors, quarantines, release }
}

const request = (overrides: Partial<TextPassRequest> = {}): TextPassRequest => ({
  purpose: 'commit-message',
  agentId: AGENT,
  systemPrompt: 'POLICY',
  prompt: 'DIFF',
  signal: new AbortController().signal,
  ...overrides
})

describe('TextPasses', () => {
  it('returns the text the runtime answered with', async () => {
    const { passes } = setup({ answer: ['feat(dock): ', 'draft a message'] })

    const result = await passes.run(request())

    expect(result).toEqual({ output: 'feat(dock): draft a message', stopReason: 'end_turn' })
  })

  it('opens a fresh session without MCP servers for each pass, in the same empty directory', async () => {
    const { passes, host } = setup()

    await passes.run(request())
    await passes.run(request())

    const [first, second] = host.newSession.mock.calls
    expect(first![0]).toContain('agentconnect-text-pass-')
    expect(first![1]).toEqual([])
    expect(second![0]).toBe(first![0])
    expect(host.discardSession.mock.calls).toEqual([['sess-1'], ['sess-2']])
  })

  it.each([
    { takesSystemPrompt: true, systemPrompt: 'POLICY', text: 'DIFF' },
    { takesSystemPrompt: false, systemPrompt: undefined, text: 'POLICY\n\nDIFF' }
  ])('sends the policy where the runtime reads it (system prompt: $takesSystemPrompt)', async (expected) => {
    const { passes, host, prompt } = setup({ takesSystemPrompt: expected.takesSystemPrompt })

    await passes.run(request())

    expect(host.newSession.mock.calls[0]![3]).toBe(expected.systemPrompt)
    expect(prompt.mock.calls[0]![0].text).toBe(expected.text)
  })
})

describe('a pass is read-only', () => {
  it('switches the session to a read-only mode before it prompts', async () => {
    const { passes, host, prompt } = setup()

    await passes.run(request())

    expect(host.setSessionPermissionMode).toHaveBeenCalledWith('sess-1', 'plan')
    expect(host.setSessionPermissionMode).toHaveBeenCalledBefore(prompt)
  })

  it.each([
    { problem: 'offers no read-only mode', runtime: { modes: ['default', 'accept-edits'] } },
    { problem: 'rejects the mode', runtime: { acceptsMode: false } }
  ])('sends nothing to a runtime that $problem, and discards the session', async ({ runtime }) => {
    const { passes, host, prompt } = setup(runtime)

    await expect(passes.run(request())).rejects.toThrow('read-only/plan mode')

    expect(prompt).not.toHaveBeenCalled()
    expect(host.discardSession).toHaveBeenCalledWith('sess-1')
  })
})

describe('a pass that does not finish', () => {
  it('never starts for a caller that has already given up', async () => {
    const { passes, host } = setup()

    await expect(passes.run(request({ signal: AbortSignal.abort() }))).rejects.toThrow('canceled before dispatch')

    expect(host.newSession).not.toHaveBeenCalled()
  })

  it('rejects an unknown agent', async () => {
    const { passes } = setup()

    await expect(passes.run(request({ agentId: 'ghost' }))).rejects.toThrow('unknown agent ghost')
  })

  it('cancels the runtime when the caller gives up mid-answer', async () => {
    const caller = new AbortController()
    const { passes, host } = setup({
      answer: [],
      onPrompt: async () => {
        caller.abort()
        return { stopReason: 'cancelled' }
      }
    })

    const result = await passes.run(request({ signal: caller.signal }))

    expect(result).toEqual({ output: '', stopReason: 'cancelled' })
    expect(host.cancel).toHaveBeenCalledWith('sess-1')
    expect(host.discardSession).toHaveBeenCalledWith('sess-1')
  })
})

describe('what a runtime sends after its pass', () => {
  it('is dropped, with one quarantine kept per warm host', async () => {
    const { passes, collectors, quarantines } = setup()

    await passes.run(request())
    await passes.run(request())

    expect(collectors.size).toBe(0)
    expect([...quarantines]).toEqual([[pendingTurnKey(WARM_HOST, 'sess-2'), AGENT]])
  })

  it('is dropped from the moment the pass stops waiting for a stuck runtime', async () => {
    const { passes, collectors, quarantines } = setup({
      onPrompt: async ({ onDetached }) => {
        onDetached()
        expect(collectors.size).toBe(0)
        expect(quarantines.size).toBe(1)
        throw new Error('ignored session/cancel')
      }
    })

    await expect(passes.run(request())).rejects.toThrow('ignored session/cancel')
  })

  it('needs no quarantine once a host started for the pass has stopped', async () => {
    const { passes, quarantines, release } = setup({ modelSessions: true })

    await passes.run(request())

    expect(release).toHaveBeenCalledOnce()
    expect(quarantines.size).toBe(0)
  })

  it('releases a host started for the pass when its session cannot open', async () => {
    const { passes, host, release } = setup({ modelSessions: true })
    host.newSession.mockRejectedValue(new Error('runtime is gone'))

    await expect(passes.run(request())).rejects.toThrow('runtime is gone')

    expect(release).toHaveBeenCalledOnce()
  })
})
