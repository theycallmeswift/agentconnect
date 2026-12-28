// A run that posts its reply instead of an anchor: the first thing it has to show opens its Slack thread.
import { describe, expect, it, vi } from 'vitest'
import { openThreadWithFailure, openThreadWithOutcome, reserveReplyThread } from '../src/daemon/reply-as-post.js'
import type { NormalizedMessage } from '../src/messages/normalized.js'
import { openSlackThread } from '../src/platforms/slack/open-thread.js'
import { applySlackAction, type SlackTurnState } from '../src/platforms/slack/turn-output.js'
import { MAX_POSTED_ANSWER_CHARS } from '../src/session/answer-summary.js'
import { NO_RESPONSE_SENTINEL } from '../src/session/no-response.js'
import { SlackConnection } from '../src/slack/connection.js'

const CHANNEL = 'C1'
const ROOT = '1800000000.000100'
const ANCHOR_TEXT = '⏰ Quiet check\nPrompt: look for new issues'
const SUMMARY = '40 items, none urgent.'
const QUIET_TEXT = '⏰ Quiet check: nothing to report'

const fire = (msg: Partial<NormalizedMessage> = {}) =>
  ({ threadUrl: 'https://example.slack.com/old', replyAsPost: true, ...msg }) as NormalizedMessage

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
      conversations: { info: async () => ({ channel: { id: CHANNEL } }) },
      agents: { sessions: { setStatus } }
    }
  }
  const connection = new SlackConnection(
    { group: { appToken: 'xapp-1', botToken: 'xoxb', integrations: [] }, sendIntervalMs: 0 } as never,
    () => app as never
  )
  const msg = (await reserveReplyThread(connection, fire(), CHANNEL, ANCHOR_TEXT))!
  const thread = msg.thread!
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
  const reply: { text: string; taskResult?: { finalText(): string } } = { text: '' }
  const turn = { conn: connection, plan, chrome: {}, reply, entry: { msg } } as never
  const state: SlackTurnState = {}
  const host = { appendTranscript: vi.fn(), monotonicTs: () => '1', debug: () => {} } as never
  const surface = {
    openThread: (_turn: unknown, answer?: string) => openSlackThread(host, turn, state, async () => SUMMARY, answer)
  }

  return {
    connection,
    thread,
    posts,
    setStatus,
    apply: (action: Parameters<typeof applySlackAction>[3]) => applySlackAction(host, turn, state, action),
    fail: () => openThreadWithFailure(surface, turn),
    finish: (rawText: string, stopReason = 'end_turn') => {
      Object.assign(reply, { text: rawText, taskResult: { finalText: () => rawText } })
      return openThreadWithOutcome(surface, turn, stopReason)
    }
  }
}

describe('reserving the thread of a run that posts its reply', () => {
  it('keys the fire on the reserved thread, with no link to it yet', async () => {
    const gateway = { reserveThread: async () => '1.000001' }

    const reserved = await reserveReplyThread(gateway, fire(), CHANNEL, ANCHOR_TEXT)

    expect(reserved).toEqual({
      replyAsPost: true,
      channel: CHANNEL,
      thread: '1.000001',
      reservedThread: { quietText: QUIET_TEXT }
    })
  })

  it.each([
    { reason: 'the fire did not ask for it', gateway: { reserveThread: async () => '1.000001' }, replyAsPost: false },
    { reason: 'the platform cannot hold a thread', gateway: {}, replyAsPost: true },
    { reason: 'this channel cannot hold one', gateway: { reserveThread: async () => undefined }, replyAsPost: true }
  ])('leaves the fire to post its anchor when $reason', async ({ gateway, replyAsPost }) => {
    expect(await reserveReplyThread(gateway, fire({ replyAsPost }), CHANNEL, ANCHOR_TEXT)).toBeUndefined()
  })
})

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

    await run.finish(answer)

    expect(run.posts).toEqual([{ text: answer, thread: undefined }])
  })

  it('opens with a summary of a longer answer and puts the whole answer under it', async () => {
    const run = await startRun()
    const answer = 'a'.repeat(MAX_POSTED_ANSWER_CHARS + 1)

    await run.finish(answer)

    expect(run.posts).toEqual([
      { text: SUMMARY, thread: undefined },
      { text: answer, thread: ROOT }
    ])
  })

  it('opens with a card that needs a person and puts the answer under it once', async () => {
    const run = await startRun()

    await run.connection.postBlocks(CHANNEL, [], 'Allow this?', run.thread)
    await run.apply({ kind: 'post', text: 'Draft created.' })
    await run.finish('Draft created.')

    expect(run.posts.map((post) => post.thread)).toEqual([undefined, ROOT])
  })

  it('opens with the failure notice when the run fails', async () => {
    const run = await startRun()

    await run.apply({ kind: 'post', text: 'Let me check.' })
    await run.apply({ kind: 'post', text: '⚠️ Agent failed to respond', attributed: false })
    await run.fail()

    expect(run.posts).toEqual([{ text: '⚠️ Agent failed to respond', thread: undefined }])
  })

  it.each([
    { outcome: 'wrote nothing', rawText: '' },
    { outcome: 'chose silence after narrating', rawText: `Let me check.${NO_RESPONSE_SENTINEL}` }
  ])('says there is nothing to report when the run $outcome', async ({ rawText }) => {
    const run = await startRun()

    await run.finish(rawText)

    expect(run.posts).toEqual([{ text: QUIET_TEXT, thread: undefined }])
  })

  it('posts nothing when a run is cancelled before it says anything', async () => {
    const run = await startRun()

    await run.finish('', 'cancelled')

    expect(run.posts).toEqual([])
  })
})
