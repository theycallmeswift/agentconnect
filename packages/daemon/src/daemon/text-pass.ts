// A model call of the daemon's own that answers with text: silent, read-only, and in a fresh session on the agent's runtime.
import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AcpHost } from '../acp/acp-host.js'
import { agentHostKey, type HostKey } from '../acp/host-key.js'
import type { LoadedAgent } from '../agents/load-agents.js'
import { internalSessionKey, type ModelSessionHostPool } from '../key-server/session-hosts.js'
import { CLAUDE_HEADLESS_DISALLOWED_TOOLS } from '../runtime-defs/claude-runtime.js'
import { internalPassSlot, type InternalPassSessions } from '../runtimes/runtime-commands.js'
import { HEADLESS_PASS_LIMIT_MS } from './constants.js'
import { pendingTurnKey, type MemoryExtractionCollector } from './turn-types.js'

/** What a pass needs from the daemon that runs it. */
export interface TextPassHost {
  agent(agentId: string): LoadedAgent | undefined
  modelSessions(): ModelSessionHostPool
  ensureHost(key: HostKey): Promise<AcpHost>
  internalPassSessions: InternalPassSessions
  /** Where the update stream delivers a running pass's text. */
  collectors: Map<string, MemoryExtractionCollector>
  /** Finished passes whose late updates are dropped. */
  quarantines: Map<string, string>
  readOnlyPassMode(runtime: string, modes: string[]): string | undefined
  rematerializeConfigFiles(agentId: string): void
  promptWithCancelBackstop(
    host: AcpHost,
    sessionId: string,
    text: string,
    signal: AbortSignal,
    onDetached: (prompt: ReturnType<AcpHost['prompt']>) => void,
    label: string,
    limitMs: number
  ): ReturnType<AcpHost['prompt']>
  debug(message: string): void
}

export interface TextPassRequest {
  /** Names the pass in logs and errors. */
  purpose: string
  agentId: string
  systemPrompt: string
  prompt: string
  signal: AbortSignal
}

export class TextPasses {
  /** Throwaway empty cwd per agent, never written to. */
  readonly dirs = new Map<string, string>()
  /** The quarantine key of each agent's last pass. */
  private readonly tombstones = new Map<string, string>()

  constructor(private readonly host: TextPassHost) {}

  /** Run one pass; credential exposure follows memory-dreaming.md §8. */
  async run(request: TextPassRequest): Promise<{ output: string; stopReason: string }> {
    const { purpose, agentId, signal } = request
    const agent = this.host.agent(agentId)
    if (!agent) throw new Error(`unknown agent ${agentId}`)
    if (signal.aborted) throw new Error(`${purpose} pass canceled before dispatch`)

    const modelSessions = this.host.modelSessions()
    const modelSessionKey = modelSessions.enabled ? internalSessionKey.commit(agentId, randomUUID()) : undefined
    const selected = modelSessionKey ? await modelSessions.ensure(agent, modelSessionKey) : undefined
    const owner = selected?.hostKey ?? agentHostKey(agentId)
    const acpHost = selected?.host ?? (await this.host.ensureHost(agentHostKey(agentId)))
    const release = modelSessionKey ? () => modelSessions.release(modelSessionKey) : undefined
    try {
      return await this.runOnHost(request, agent, owner, acpHost, release)
    } catch (error) {
      await release?.()
      throw error
    }
  }

  private async runOnHost(
    { purpose, agentId, systemPrompt, prompt, signal }: TextPassRequest,
    agent: LoadedAgent,
    owner: HostKey,
    acpHost: AcpHost,
    /** Stops a host started for this pass alone. */
    release?: () => Promise<void>
  ): Promise<{ output: string; stopReason: string }> {
    // Carry the policy as system context when supported, otherwise prepend it to the prompt.
    const trusted = acpHost.usesMetaSystemPrompt()
    const sessionId = await acpHost.newSession(
      await this.dirFor(agentId),
      [],
      undefined,
      trusted ? systemPrompt : undefined,
      [],
      undefined,
      CLAUDE_HEADLESS_DISALLOWED_TOOLS
    )
    const key = pendingTurnKey(owner, sessionId)
    // Register before any await so early command advertisements stay internal.
    this.host.internalPassSessions.add(internalPassSlot.commit(agentId, sessionId), key)
    const onAbort = () => void acpHost.cancel(sessionId).catch(() => {})
    try {
      // Even a cold utility host learns this session's modes before any untrusted text is prompted.
      const modes = acpHost.permissionModeOptions(sessionId)?.modes ?? []
      const readOnlyMode = this.host.readOnlyPassMode(agent.runtime, modes)
      if (!readOnlyMode) throw new Error('runtime lacks a verified read-only/plan mode')
      if (!(await acpHost.setSessionPermissionMode(sessionId, readOnlyMode))) {
        throw new Error('runtime rejected the read-only/plan mode')
      }
      if (signal.aborted) throw new Error(`${purpose} pass canceled before dispatch`)

      signal.addEventListener('abort', onAbort, { once: true })
      const chunks: string[] = []
      this.host.quarantines.delete(key)
      this.host.collectors.set(key, { chunks, builtinSystemToolCallIds: new Set() })
      try {
        // Every prompt needs the agent's config files to exist for its turn.
        this.host.rematerializeConfigFiles(agentId)
        const result = await this.host.promptWithCancelBackstop(
          acpHost,
          sessionId,
          trusted ? prompt : `${systemPrompt}\n\n${prompt}`,
          signal,
          (detached) => {
            // Release the chunks but keep a key-only tombstone: a detached adapter can still emit.
            this.host.collectors.delete(key)
            this.retainTombstone(agentId, key)
            void detached.catch(() => {})
          },
          `${purpose} pass`,
          HEADLESS_PASS_LIMIT_MS
        )
        // Token counts only, never content: a pass has no session row, so this line is its only record of cost.
        this.host.debug(
          `${purpose}: agent "${agentId}" answered (${result.stopReason}, ${result.usage?.totalTokens ?? 0} tokens)`
        )
        return { output: chunks.join(''), stopReason: String(result.stopReason) }
      } finally {
        signal.removeEventListener('abort', onAbort)
        this.retainTombstone(agentId, key)
        this.host.collectors.delete(key)
      }
    } finally {
      acpHost.discardSession(sessionId)
      this.host.internalPassSessions.delete(key)
      if (release) {
        await release()
        // The host stopped, so nothing late can arrive.
        this.host.quarantines.delete(key)
        if (this.tombstones.get(agentId) === key) this.tombstones.delete(agentId)
      }
    }
  }

  private async dirFor(agentId: string): Promise<string> {
    const existing = this.dirs.get(agentId)
    if (existing) return existing

    const created = await mkdtemp(join(tmpdir(), 'agentconnect-text-pass-'))
    this.dirs.set(agentId, created)
    return created
  }

  /** Fence off a finished pass's late updates, and drop the fence before it so a warm host never accumulates them. */
  private retainTombstone(agentId: string, key: string): void {
    const prior = this.tombstones.get(agentId)
    if (prior && prior !== key) this.host.quarantines.delete(prior)
    this.tombstones.set(agentId, key)
    this.host.quarantines.set(key, agentId)
  }
}
