// A run's Slack thread opens with the first thing the run has to show.
import { describe, expect, it, vi } from 'vitest'
import { Daemon } from '../src/daemon.js'
import type { NormalizedMessage } from '../src/messages/normalized.js'
import { applySlackAction, openSlackThread, type SlackTurnState } from '../src/platforms/slack/turn-output.js'
import { MAX_POSTED_ANSWER_CHARS } from '../src/session/answer-summary.js'
import { NO_RESPONSE_SENTINEL } from '../src/session/no-response.js'
import { SlackConnection } from '../src/slack/connection.js'
import type { LocalStore } from '../src/store/local-store.js'
import { fakeSlackAppFactory } from './fakes/slack-app.js'
import { openTestStore } from './store-support.js'

const CHANNEL = 'C1'
const ROOT = '1800000000.000100'
const QUIET_TEXT = '⏰ Quiet check: nothing to report'

/** A turn in a reserved thread, on a real connection over a fake Slack client that records its posts. */
async function startRun() {
  const posts: { text: string; thread: unknown }[] = []
  const postMessage = async (payload: Record<string, unknown>) => {
    posts.push({ text: String(payload.text), thread: payload.thread_ts })
    return { ts: posts.length === 1 ? ROOT : `1800000000.00020${posts.length}` }
  }
  const setStatus = vi.fn(async () => ({}))
  const app = {
    client: {
      chat: { postMessage, getPermalink: async () => ({}) },
      agents: { sessions: { setStatus } }
    }
  }
  const connection = new SlackConnection(
    { group: { appToken: 'xapp-1', botToken: 'xoxb', integrations: [] }, sendIntervalMs: 0 } as never,
    () => app as never
  )
  const thread = await connection.reserveThread(CHANNEL)
  const plan = {
    channel: CHANNEL,
    thread,
    statusThread: thread,
    sessionThread: thread,
    transcriptChannel: CHANNEL,
    agentId: 'agent-1',
    agentName: 'Butler',
    sessionKey: 'session-1',
    platform: 'slack',
    isDm: false
  }
  const turn = { conn: connection, plan, chrome: {}, reply: {} }
  const state: SlackTurnState = {}
  const host = { appendTranscript: vi.fn(), monotonicTs: () => '1', debug: () => {} } as never

  return {
    connection,
    thread,
    posts,
    setStatus,
    apply: (action: Parameters<typeof applySlackAction>[3]) => applySlackAction(host, turn, state, action),
    finish: (answer?: string, summarize = async () => '') => openSlackThread(host, turn, state, summarize, answer),
    settle: (rawText: string, stopReason = 'end_turn') => {
      const daemon: any = new Daemon({ sandboxMechanism: null })
      const entry = { msg: { deferredAnchor: { quietText: QUIET_TEXT } } }
      return daemon.openThreadWithOutcome({ ...turn, entry, turnState: state, reply: { text: rawText } }, stopReason)
    }
  }
}

describe('a run whose reply opens its thread', () => {
  it('posts nothing while the run works, then only the answer, as a root post', async () => {
    const run = await startRun()

    await run.apply({ kind: 'set-status', text: 'is thinking…' })
    await run.apply({ kind: 'progress', text: 'Reading' } as never)
    await run.apply({ kind: 'post', text: 'Let me check.' })
    await run.apply({ kind: 'post', text: 'All clear.' })
    const postsWhileWorking = [...run.posts]
    await run.finish('All clear.')

    expect(postsWhileWorking).toEqual([])
    expect(run.setStatus).not.toHaveBeenCalled()
    expect(run.posts).toEqual([{ text: 'All clear.', thread: undefined }])
  })

  it('opens with the whole of an answer at the length limit', async () => {
    const run = await startRun()
    const answer = 'a'.repeat(MAX_POSTED_ANSWER_CHARS)

    await run.finish(answer, async () => 'Unused summary.')

    expect(run.posts).toEqual([{ text: answer, thread: undefined }])
  })

  it('opens with a summary of a long answer and puts the whole answer in the thread', async () => {
    const run = await startRun()
    const answer = 'a'.repeat(MAX_POSTED_ANSWER_CHARS + 1)

    await run.finish(answer, async () => '40 items, none urgent.')

    expect(run.posts).toEqual([
      { text: '40 items, none urgent.', thread: undefined },
      { text: answer, thread: ROOT }
    ])
  })

  it('opens with a card that needs a person and puts the answer under it', async () => {
    const run = await startRun()

    await run.connection.postBlocks(CHANNEL, [], 'Allow this?', run.thread)
    await run.apply({ kind: 'post', text: 'Draft created.' })
    await run.finish('Draft created.')

    expect(run.posts.map((post) => post.thread)).toEqual([undefined, ROOT])
  })

  it('opens with the last text the run wrote when no answer follows it', async () => {
    const run = await startRun()

    await run.apply({ kind: 'post', text: 'Let me check.' })
    await run.apply({ kind: 'post', text: '⚠️ Agent failed to respond', attributed: false })
    await run.finish()

    expect(run.posts).toEqual([{ text: '⚠️ Agent failed to respond', thread: undefined }])
  })

  it.each([
    { outcome: 'wrote nothing', rawText: '' },
    { outcome: 'chose silence after narrating', rawText: `Let me check.${NO_RESPONSE_SENTINEL}` }
  ])('says there is nothing to report when the run $outcome', async ({ rawText }) => {
    const run = await startRun()

    await run.settle(rawText)

    expect(run.posts).toEqual([{ text: QUIET_TEXT, thread: undefined }])
  })

  it('posts nothing when a run is cancelled before it says anything', async () => {
    const run = await startRun()

    await run.settle('', 'cancelled')

    expect(run.posts).toEqual([])
  })

  it('links to the thread only once its post exists', async () => {
    const run = await startRun()
    Object.assign(run.connection, { workspaceUrl: 'https://example.slack.com/' })

    const linkWhileWaiting = run.connection.threadUrl(CHANNEL, run.thread)
    await run.finish('All clear.')
    const linkOncePosted = run.connection.threadUrl(CHANNEL, run.thread)

    expect(linkWhileWaiting).toBeUndefined()
    expect(linkOncePosted).toBe('https://example.slack.com/archives/C1/p1800000000000100')
  })

  it('brings a person’s reply under the post back to the run’s session', async () => {
    const run = await startRun()
    const reply = { channel: CHANNEL, thread: ROOT, isDm: true } as NormalizedMessage

    await run.finish('All clear.')
    await run.connection.prepareInboundMessage(reply)
    await run.connection.postMessage(CHANNEL, 'Sure.', reply.thread)

    expect(reply.thread).toBe(run.thread)
    expect(run.posts.map((post) => post.thread)).toEqual([undefined, ROOT])
  })
})

/** A started connection that saves its reserved threads in `store`, as each daemon start opens one. */
async function connect(store: LocalStore, userId = 'U1') {
  const postMessage = vi.fn(async (_payload: Record<string, unknown>) => ({ ts: ROOT }))
  const deps = {
    group: { appToken: 'xapp-1', botToken: 'xoxb', integrations: [] },
    sendIntervalMs: 0,
    savedRoots: store.slackDeferredRoots
  }
  const connection = new SlackConnection(deps as never, (options) => {
    const app = fakeSlackAppFactory({ teamId: 'T1', userId })(options)
    return { ...app, client: { ...app.client, chat: { ...app.client.chat, postMessage } } } as never
  })
  await connection.start()

  return { connection, postMessage }
}

describe('a reserved thread after a daemon restart', () => {
  it('still brings a reply under the post back to its session, and answers there', async () => {
    const store = await openTestStore()
    const before = await connect(store)
    const thread = await before.connection.reserveThread(CHANNEL)
    await before.connection.postMessage(CHANNEL, 'All clear.', thread)
    const reply = { channel: CHANNEL, thread: ROOT, isDm: true } as NormalizedMessage

    const after = await connect(store)
    await after.connection.prepareInboundMessage(reply)
    await after.connection.postMessage(CHANNEL, 'Sure.', reply.thread)

    expect(reply.thread).toBe(thread)
    expect(after.postMessage.mock.calls[0]?.[0]).toMatchObject({ thread_ts: ROOT })
    await store.close()
  })

  it('still opens with the first message when nothing was posted before the restart', async () => {
    const store = await openTestStore()
    const before = await connect(store)
    const thread = await before.connection.reserveThread(CHANNEL)

    const after = await connect(store)
    const waiting = after.connection.awaitsRoot(CHANNEL, thread)
    await after.connection.postMessage(CHANNEL, 'All clear.', thread)

    expect(waiting).toBe(true)
    expect(after.postMessage.mock.calls[0]?.[0]).not.toHaveProperty('thread_ts')
    await store.close()
  })

  it('leaves another bot’s reply on the thread Slack named', async () => {
    const store = await openTestStore()
    const owner = await connect(store)
    await owner.connection.postMessage(CHANNEL, 'All clear.', await owner.connection.reserveThread(CHANNEL))
    const reply = { channel: CHANNEL, thread: ROOT, isDm: true } as NormalizedMessage

    const other = await connect(store, 'U2')
    await other.connection.prepareInboundMessage(reply)

    expect(reply.thread).toBe(ROOT)
    await store.close()
  })

  it('still posts when the store cannot save the thread', async () => {
    const store = await openTestStore()
    const run = await connect(store)
    vi.spyOn(store.slackDeferredRoots, 'put').mockRejectedValue(new Error('disk full'))

    const thread = await run.connection.reserveThread(CHANNEL)
    await run.connection.postMessage(CHANNEL, 'All clear.', thread)

    expect(run.postMessage).toHaveBeenCalledTimes(1)
    await store.close()
  })
})
