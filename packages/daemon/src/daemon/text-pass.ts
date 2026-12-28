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
import type { PassSession, TextPassOutput } from './text-pass-output.js'
import { pendingTurnKey } from './turn-types.js'

export interface TextPassRequest {
  /** Names the pass in logs and errors. */
  purpose: string
  agentId: string
  systemPrompt: string
  prompt: string
  signal: AbortSignal
}

export interface TextPassResult {
  output: string
  stopReason: string
}

/** One prompt to a pass's session. */
export interface PassPrompt {
  host: AcpHost
  sessionId: string
  text: string
  signal: AbortSignal
  /** Names the pass in errors. */
  label: string
  /** Called when a runtime ignores its cancel and the pass stops waiting for it. */
  onDetached: () => void
}

/** What a pass needs from the daemon that runs it. */
export interface TextPassDaemon {
  agent(agentId: string): LoadedAgent | undefined
  modelSessions(): Pick<ModelSessionHostPool, 'enabled' | 'ensure' | 'release'>
  ensureHost(key: HostKey): Promise<AcpHost>
  internalSessions: InternalPassSessions
  output: TextPassOutput
  readOnlyMode(runtime: string, modes: string[]): string | undefined
  /** Write the config files that every prompt needs. */
  writeConfigFiles(agentId: string): void
  prompt(request: PassPrompt): ReturnType<AcpHost['prompt']>
  debug(message: string): void
}

/** The runtime a pass runs on. */
interface PassHost {
  host: AcpHost
  hostKey: HostKey
  release(): Promise<void>
}

/**
 * The daemon's own model calls that answer with text, such as drafting a commit message. Each runs
 * read-only in a fresh session on the agent's runtime, and never reaches a transcript.
 */
export class TextPasses {
  /** An empty working directory per agent, so a pass never loads the workspace's instructions. */
  readonly dirs = new Map<string, string>()

  constructor(private readonly daemon: TextPassDaemon) {}

  /** Run one pass; credential exposure follows memory-dreaming.md §8. */
  async run(request: TextPassRequest): Promise<TextPassResult> {
    const agent = this.daemon.agent(request.agentId)
    if (!agent) throw new Error(`unknown agent ${request.agentId}`)
    throwIfCanceled(request)

    const passHost = await this.acquireHost(agent, request.agentId)
    try {
      return await this.runInSession(passHost, agent, request)
    } finally {
      await passHost.release()
    }
  }

  /** The agent's warm host, or one started for this pass alone when model sessions are on. */
  private async acquireHost(agent: LoadedAgent, agentId: string): Promise<PassHost> {
    const modelSessions = this.daemon.modelSessions()
    if (!modelSessions.enabled) {
      const hostKey = agentHostKey(agentId)
      return { host: await this.daemon.ensureHost(hostKey), hostKey, release: async () => {} }
    }

    const modelSessionKey = internalSessionKey.commit(agentId, randomUUID())
    const { host, hostKey } = await modelSessions.ensure(agent, modelSessionKey)

    return {
      host,
      hostKey,
      release: async () => {
        await modelSessions.release(modelSessionKey)
        this.daemon.output.forgetHost(hostKey)
      }
    }
  }

  private async runInSession(
    { host, hostKey }: PassHost,
    agent: LoadedAgent,
    request: TextPassRequest
  ): Promise<TextPassResult> {
    const { agentId } = request
    const sessionId = await this.openSession(host, request)
    const sessionKey = pendingTurnKey(hostKey, sessionId)
    // Register before the next await, or the runtime's first command list is taken for the agent's own.
    this.daemon.internalSessions.add(internalPassSlot.commit(agentId, sessionId), sessionKey)

    try {
      await this.makeReadOnly(host, sessionId, agent.runtime)
      throwIfCanceled(request)

      return await this.ask(host, { agentId, hostKey, sessionId }, request)
    } finally {
      host.discardSession(sessionId)
      this.daemon.internalSessions.delete(sessionKey)
    }
  }

  private async openSession(host: AcpHost, { agentId, systemPrompt }: TextPassRequest): Promise<string> {
    return host.newSession(
      await this.dirFor(agentId),
      [], // no MCP servers
      undefined, // the agent's own effort
      host.usesMetaSystemPrompt() ? systemPrompt : undefined,
      [], // no other directories
      undefined, // nobody to announce it to
      CLAUDE_HEADLESS_DISALLOWED_TOOLS
    )
  }

  /** Switch the session to a mode that cannot change anything, or throw before any prompt is sent. */
  private async makeReadOnly(host: AcpHost, sessionId: string, runtime: string): Promise<void> {
    // Read the modes from this session: a host that has just started knows no others.
    const modes = host.permissionModeOptions(sessionId)?.modes ?? []
    const mode = this.daemon.readOnlyMode(runtime, modes)
    if (!mode) throw new Error('runtime lacks a verified read-only/plan mode')

    const accepted = await host.setSessionPermissionMode(sessionId, mode)
    if (!accepted) throw new Error('runtime rejected the read-only/plan mode')
  }

  /** Send the prompt and collect the answer, canceling the runtime if the caller gives up. */
  private async ask(host: AcpHost, session: PassSession, request: TextPassRequest): Promise<TextPassResult> {
    const { purpose, agentId, systemPrompt, prompt, signal } = request
    const { sessionId } = session
    const { output } = this.daemon
    const cancel = () => void host.cancel(sessionId).catch(() => {})
    signal.addEventListener('abort', cancel, { once: true })
    const chunks = output.collect(session)

    try {
      this.daemon.writeConfigFiles(agentId)
      const { stopReason, usage } = await this.daemon.prompt({
        host,
        sessionId,
        // A runtime that takes no system prompt gets the policy at the top of the prompt.
        text: host.usesMetaSystemPrompt() ? prompt : `${systemPrompt}\n\n${prompt}`,
        signal,
        label: `${purpose} pass`,
        onDetached: () => output.finish(session)
      })
      // The only record of what a pass cost, since it has no session row; never log its content.
      this.daemon.debug(`${purpose}: agent "${agentId}" answered (${stopReason}, ${usage?.totalTokens ?? 0} tokens)`)

      return { output: chunks.join(''), stopReason: String(stopReason) }
    } finally {
      signal.removeEventListener('abort', cancel)
      output.finish(session)
    }
  }

  private async dirFor(agentId: string): Promise<string> {
    const existing = this.dirs.get(agentId)
    if (existing) return existing

    const created = await mkdtemp(join(tmpdir(), 'agentconnect-text-pass-'))
    this.dirs.set(agentId, created)

    return created
  }
}

function throwIfCanceled({ purpose, signal }: TextPassRequest): void {
  if (signal.aborted) throw new Error(`${purpose} pass canceled before dispatch`)
}
