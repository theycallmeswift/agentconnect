// A reserved Slack thread: nothing is posted until its first message, which becomes the root.
import { describe, expect, it, vi } from 'vitest'
import type { NormalizedMessage } from '../src/messages/normalized.js'
import { SlackConnection } from '../src/slack/connection.js'
import type { LocalStore } from '../src/store/local-store.js'
import { fakeSlackAppFactory } from './fakes/slack-app.js'
import { openTestStore } from './store-support.js'

const CHANNEL = 'C1'
const ROOT = '1800000000.000100'
const REPLY = '1800000000.000200'

interface ConnectOptions {
  channel?: Record<string, unknown>
  /** Keeps the reserved threads for the next connection, as each daemon start opens one. */
  store?: LocalStore
  userId?: string
}

/** A started connection whose posts answer with ROOT, then REPLY. */
async function connect({ channel, store, userId }: ConnectOptions = {}) {
  const postMessage = vi.fn(async (_payload: Record<string, unknown>) => ({ ts: REPLY }))
  postMessage.mockResolvedValueOnce({ ts: ROOT })
  const deps = {
    group: { appToken: 'xapp-1', botToken: 'xoxb', integrations: [] },
    sendIntervalMs: 0,
    reservedThreads: store?.slackReservedThreads
  }
  const connection = new SlackConnection(deps as never, (options) => {
    const channels = { [CHANNEL]: { id: CHANNEL, ...channel } }
    const app = fakeSlackAppFactory({ url: 'https://example.slack.com/', teamId: 'T1', userId, channels })(options)
    return { ...app, client: { ...app.client, chat: { ...app.client.chat, postMessage } } } as never
  })
  await connection.start()

  return { connection, postMessage }
}

describe('a reserved Slack thread', () => {
  it('opens with its first message and takes the next one as a reply', async () => {
    const { connection, postMessage } = await connect()

    const thread = await connection.reserveThread(CHANNEL)
    const waitingBefore = connection.awaitsRoot(CHANNEL, thread)
    await connection.postMessage(CHANNEL, 'All clear.', thread)
    await connection.postMessage(CHANNEL, 'Details.', thread)

    expect(waitingBefore).toBe(true)
    expect(connection.awaitsRoot(CHANNEL, thread)).toBe(false)
    expect(postMessage.mock.calls.map(([payload]) => payload.thread_ts)).toEqual([undefined, ROOT])
  })

  it('has a link only once its root is posted', async () => {
    const { connection } = await connect()
    const thread = (await connection.reserveThread(CHANNEL))!

    const linkBefore = connection.threadUrl(CHANNEL, thread)
    await connection.postMessage(CHANNEL, 'All clear.', thread)

    expect(linkBefore).toBeUndefined()
    expect(connection.threadUrl(CHANNEL, thread)).toBe('https://example.slack.com/archives/C1/p1800000000000100')
  })

  it('keys a person’s reply under the root as the reserved thread', async () => {
    const { connection } = await connect()
    const thread = await connection.reserveThread(CHANNEL)
    await connection.postMessage(CHANNEL, 'All clear.', thread)
    const reply = { channel: CHANNEL, thread: ROOT, isDm: true } as NormalizedMessage

    await connection.prepareInboundMessage(reply)

    expect(reply.thread).toBe(thread)
  })

  it('joins a public channel the bot is not in, before the run starts', async () => {
    const { connection } = await connect({ channel: { is_channel: true, is_member: false } })
    const joinChannel = vi.spyOn(connection, 'joinChannel')

    await connection.reserveThread(CHANNEL)

    expect(joinChannel).toHaveBeenCalledWith(CHANNEL)
  })

  it('is not offered in a code channel, which is one thread already', async () => {
    const { connection } = await connect({
      channel: { properties: { record_channel: { record_type: 'agent_channel' } } }
    })

    expect(await connection.reserveThread(CHANNEL)).toBeUndefined()
  })
})

describe('a reserved Slack thread after a daemon restart', () => {
  it('still brings a reply under the post back to its session, and answers there', async () => {
    const store = await openTestStore()
    const before = await connect({ store })
    const thread = await before.connection.reserveThread(CHANNEL)
    await before.connection.postMessage(CHANNEL, 'All clear.', thread)
    const reply = { channel: CHANNEL, thread: ROOT, isDm: true } as NormalizedMessage

    const after = await connect({ store })
    await after.connection.prepareInboundMessage(reply)
    await after.connection.postMessage(CHANNEL, 'Sure.', reply.thread)

    expect(reply.thread).toBe(thread)
    expect(after.postMessage.mock.calls[0]?.[0]).toMatchObject({ thread_ts: ROOT })
    await store.close()
  })

  it('still opens with the first message when nothing was posted before the restart', async () => {
    const store = await openTestStore()
    const before = await connect({ store })
    const thread = await before.connection.reserveThread(CHANNEL)

    const after = await connect({ store })
    const waiting = after.connection.awaitsRoot(CHANNEL, thread)
    await after.connection.postMessage(CHANNEL, 'All clear.', thread)

    expect(waiting).toBe(true)
    expect(after.postMessage.mock.calls[0]?.[0]).not.toHaveProperty('thread_ts')
    await store.close()
  })

  it('leaves another bot’s reply on the thread Slack named', async () => {
    const store = await openTestStore()
    const owner = await connect({ store })
    await owner.connection.postMessage(CHANNEL, 'All clear.', await owner.connection.reserveThread(CHANNEL))
    const reply = { channel: CHANNEL, thread: ROOT, isDm: true } as NormalizedMessage

    const other = await connect({ store, userId: 'U2' })
    await other.connection.prepareInboundMessage(reply)

    expect(reply.thread).toBe(ROOT)
    await store.close()
  })

  it('still posts when the store cannot save the thread', async () => {
    const store = await openTestStore()
    const { connection, postMessage } = await connect({ store })
    vi.spyOn(store.slackReservedThreads, 'put').mockRejectedValue(new Error('disk full'))

    const thread = await connection.reserveThread(CHANNEL)
    await connection.postMessage(CHANNEL, 'All clear.', thread)

    expect(postMessage).toHaveBeenCalledTimes(1)
    await store.close()
  })
})
