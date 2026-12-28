import type { HostKey } from '../acp/host-key.js'
import { pendingTurnKey, type MemoryExtractionCollector } from './turn-types.js'

/** The session one text pass runs in. */
export interface PassSession {
  agentId: string
  hostKey: HostKey
  sessionId: string
}

/** Collects what each text pass's session says, and drops what it says once the pass is over. */
export class TextPassOutput {
  /** The last finished session on each host. */
  private readonly lastFinished = new Map<HostKey, string>()

  constructor(
    /** Where the daemon's update stream delivers a session's text. */
    private readonly collectors: Map<string, MemoryExtractionCollector>,
    /** The sessions whose updates the daemon drops, each with its agent. */
    private readonly quarantines: Map<string, string>
  ) {}

  /** Start collecting a session's text into the returned array. */
  collect({ hostKey, sessionId }: PassSession): string[] {
    const key = pendingTurnKey(hostKey, sessionId)
    const chunks: string[] = []
    this.quarantines.delete(key)
    this.collectors.set(key, { chunks, builtinSystemToolCallIds: new Set() })

    return chunks
  }

  /** Stop collecting, and drop whatever the runtime still sends for this session. */
  finish({ agentId, hostKey, sessionId }: PassSession): void {
    const key = pendingTurnKey(hostKey, sessionId)
    this.collectors.delete(key)
    this.quarantines.set(key, agentId)

    // One quarantine per host is enough; keeping more would pile up on a host that never stops.
    const previous = this.lastFinished.get(hostKey)
    if (previous && previous !== key) this.quarantines.delete(previous)
    this.lastFinished.set(hostKey, key)
  }

  /** Forget a host that has stopped, since nothing late can arrive from it. */
  forgetHost(hostKey: HostKey): void {
    const key = this.lastFinished.get(hostKey)
    if (key) this.quarantines.delete(key)
    this.lastFinished.delete(hostKey)
  }
}
