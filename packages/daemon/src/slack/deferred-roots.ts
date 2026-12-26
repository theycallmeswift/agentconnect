// Proof of concept: a run's Slack thread whose root post does not exist until the run has something to show.
import { randomInt } from 'node:crypto'

type Call = (...args: unknown[]) => unknown

/** The argument names Slack's Web API uses for a conversation and for a message or thread in it. */
const CHANNEL_KEYS = ['channel', 'channel_id'] as const
const THREAD_KEYS = ['thread_ts', 'ts', 'message_ts', 'timestamp'] as const

/** Maps each stand-in thread id a session is keyed on to the post that became its root, in memory only. */
export class DeferredRoots {
  /** `channel:stand-in` to the real root, or undefined while nothing is posted. */
  private readonly roots = new Map<string, string | undefined>()
  /** `channel:real root` to the stand-in. */
  private readonly standIns = new Map<string, string>()

  /** Reserve a thread in `channel`; the id is shaped like a Slack ts because transcripts order by it. */
  reserve(channel: string, nowMs: number): string {
    const id = `${Math.floor(nowMs / 1000)}.${String(randomInt(1_000_000)).padStart(6, '0')}`
    if (this.roots.has(`${channel}:${id}`)) return this.reserve(channel, nowMs)
    this.roots.set(`${channel}:${id}`, undefined)
    return id
  }

  /** Whether `thread` is reserved and still has no root post. */
  isWaiting(channel: string, thread: string | undefined): boolean {
    const key = `${channel}:${thread}`
    return this.roots.has(key) && this.roots.get(key) === undefined
  }

  /** The thread Slack knows; undefined while the root is not posted. */
  slackThread(channel: string, thread: string): string | undefined {
    const key = `${channel}:${thread}`
    return this.roots.has(key) ? this.roots.get(key) : thread
  }

  /** The thread the session is keyed on, for a message Slack delivered in `thread`. */
  sessionThread(channel: string, thread: string): string {
    return this.standIns.get(`${channel}:${thread}`) ?? thread
  }

  private bind(channel: string, standIn: string, root: string): void {
    this.roots.set(`${channel}:${standIn}`, root)
    this.standIns.set(`${channel}:${root}`, standIn)
  }

  /** A Web API client that sends stand-ins as their real thread and turns the first post into the root. */
  wrap<T extends object>(client: T, path = ''): T {
    return new Proxy(client, {
      get: (target, prop) => {
        const value: unknown = Reflect.get(target, prop, target)
        if (typeof prop !== 'string') return value
        const at = path ? `${path}.${prop}` : prop
        if (typeof value === 'function')
          return (...args: unknown[]) => this.call(at, (...sent) => (value as Call).apply(target, sent), args)
        return value !== null && typeof value === 'object' ? this.wrap(value, at) : value
      }
    })
  }

  private call(path: string, send: Call, args: unknown[]): unknown {
    const method = path === 'apiCall' ? String(args[0]) : path
    const index = path === 'apiCall' ? 1 : 0
    const payload = args[index] as Record<string, unknown> | undefined
    const channel = CHANNEL_KEYS.map((key) => payload?.[key]).find((value) => typeof value === 'string')
    if (!payload || typeof channel !== 'string') return send(...args)
    const threadKey = THREAD_KEYS.find((key) => this.roots.has(`${channel}:${String(payload[key])}`))
    if (!threadKey) return send(...args)
    const standIn = String(payload[threadKey])
    const { [threadKey]: _standIn, ...rest } = payload
    const sendWith = (next: Record<string, unknown>) =>
      send(...args.slice(0, index), next, ...args.slice(index + 1)) as Promise<{ ts?: string }>
    const root = this.slackThread(channel, standIn)
    if (root !== undefined) return sendWith({ ...rest, [threadKey]: root })
    // Nothing is posted yet: a post becomes the root, and status, title and thread reads have nothing to act on.
    if (method !== 'chat.postMessage') return Promise.resolve({ ok: true, messages: [] })
    return sendWith(rest).then((result) => {
      if (result?.ts) this.bind(channel, standIn, result.ts)
      return result
    })
  }
}
