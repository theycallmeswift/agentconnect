// A run's Slack thread whose root post does not exist until the run has something to show.
import { randomInt } from 'node:crypto'

type ApiPayload = Record<string, unknown>
type ApiMethod = (...args: unknown[]) => unknown

/** The argument names Slack's Web API uses for a conversation. */
const CHANNEL_KEYS = ['channel', 'channel_id'] as const
/** The argument names Slack's Web API uses for a message or thread. */
const THREAD_KEYS = ['thread_ts', 'ts', 'message_ts', 'timestamp'] as const

/** Maps the stand-in thread id a session is keyed on to the post that became its root, in memory only. */
export class DeferredRoots {
  /** `channel:stand-in` to the root post, or to undefined while nothing is posted. */
  private readonly roots = new Map<string, string | undefined>()
  /** `channel:root post` to the stand-in. */
  private readonly standIns = new Map<string, string>()

  /** Reserve a thread in `channel`; its stand-in is shaped like a Slack ts because transcripts order by it. */
  reserve(channel: string, nowMs: number): string {
    const standIn = `${Math.floor(nowMs / 1000)}.${String(randomInt(1_000_000)).padStart(6, '0')}`
    if (this.roots.has(`${channel}:${standIn}`)) return this.reserve(channel, nowMs)

    this.roots.set(`${channel}:${standIn}`, undefined)

    return standIn
  }

  /** Whether `thread` is reserved and still has no root post. */
  isWaiting(channel: string, thread: string | undefined): boolean {
    return thread !== undefined && this.slackThread(channel, thread) === undefined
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

  /** A Web API client that sends each stand-in as its root post and turns the first message to it into that post. */
  wrap<T extends object>(client: T, parentPath = ''): T {
    return new Proxy(client, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property, target)
        if (typeof property !== 'string') return value

        const path = `${parentPath}${property}`
        if (typeof value === 'function') {
          const send: ApiMethod = (...args) => Reflect.apply(value, target, args)
          return (...args: unknown[]) => this.call(path, send, args)
        }

        return value !== null && typeof value === 'object' ? this.wrap(value, `${path}.`) : value
      }
    })
  }

  /** Send one Web API call, with any stand-in in its payload resolved. */
  private call(path: string, send: ApiMethod, args: unknown[]): unknown {
    // `apiCall` takes the method's name before the payload.
    const [method, payloadIndex] = path === 'apiCall' ? [String(args[0]), 1] : [path, 0]
    const payload = args[payloadIndex] as ApiPayload | undefined
    const channel = CHANNEL_KEYS.map((key) => payload?.[key]).find((value) => typeof value === 'string')
    const threadKey = THREAD_KEYS.find((key) => this.roots.has(`${channel}:${payload?.[key]}`))
    if (!payload || !channel || !threadKey) return send(...args)

    const { [threadKey]: thread, ...unthreaded } = payload
    const standIn = String(thread)
    const sendPayload = (resolved: ApiPayload) =>
      send(...args.slice(0, payloadIndex), resolved, ...args.slice(payloadIndex + 1))
    const root = this.slackThread(channel, standIn)
    if (root !== undefined) return sendPayload({ ...unthreaded, [threadKey]: root })

    // Status, title and thread reads have nothing to act on yet.
    if (method !== 'chat.postMessage') return Promise.resolve({ ok: true, messages: [] })

    return this.postRoot(channel, standIn, sendPayload(unthreaded) as Promise<{ ts?: string }>)
  }

  /** Bind the stand-in to the post in flight once Slack answers with its ts. */
  private async postRoot<T extends { ts?: string }>(channel: string, standIn: string, post: Promise<T>): Promise<T> {
    const result = await post
    if (result?.ts) {
      this.roots.set(`${channel}:${standIn}`, result.ts)
      this.standIns.set(`${channel}:${result.ts}`, standIn)
    }

    return result
  }
}
