// Proof of concept: a run's Slack thread opens with the first thing it has to show.
import { describe, expect, it, vi } from 'vitest'
import { SlackConnection } from '../src/slack/connection.js'
import { applySlackAction, postHeldSlackAnswer, type SlackTurnState } from '../src/platforms/slack/turn-output.js'
import type { NormalizedMessage } from '../src/messages/normalized.js'

const CHANNEL = 'C1'
const ROOT = '1800000000.000100'

function world() {
  let posts = 0
  const postMessage = vi.fn(async (_: Record<string, unknown>) => ({ ts: posts++ ? `1800000000.00020${posts}` : ROOT }))
  const setStatus = vi.fn(async () => ({}))
  const app = {
    client: {
      chat: { postMessage, getPermalink: vi.fn(async () => ({})) },
      agents: { sessions: { setStatus } }
    }
  }
  const conn = new SlackConnection(
    { group: { appToken: 'xapp-1', botToken: 'xoxb', integrations: [] }, sendIntervalMs: 0 } as never,
    () => app as never
  )
  const thread = conn.reserveThread(CHANNEL)
  const plan = {
    channel: CHANNEL,
    thread,
    statusThread: thread,
    sessionThread: thread,
    transcriptChannel: CHANNEL,
    agentId: 'a1',
    agentName: 'Butler',
    sessionKey: 'k',
    platform: 'slack',
    isDm: false
  }
  const turn = { conn, plan, chrome: {}, reply: {} }
  const state: SlackTurnState = {}
  const host = { appendTranscript: vi.fn(), monotonicTs: () => '1', debug: () => {} } as never
  const apply = (action: Parameters<typeof applySlackAction>[3]) => applySlackAction(host, turn, state, action)
  const finish = (answer: string) => postHeldSlackAnswer(host, turn, state, answer)
  return { conn, thread, postMessage, setStatus, apply, finish }
}

const threadsOf = (post: ReturnType<typeof world>['postMessage']) => post.mock.calls.map(([sent]) => sent.thread_ts)

describe('a run whose reply opens its thread', () => {
  it('posts nothing while the run works, then only the answer, as a root post', async () => {
    const w = world()
    await w.apply({ kind: 'set-status', text: 'is thinking…' })
    await w.apply({ kind: 'progress', text: 'Reading' } as never)
    await w.apply({ kind: 'post', text: 'Let me check.' })
    expect(w.postMessage).not.toHaveBeenCalled()
    expect(w.setStatus).not.toHaveBeenCalled()
    await w.apply({ kind: 'post', text: 'All clear.' })
    await w.finish('All clear.')
    expect(w.postMessage).toHaveBeenCalledTimes(1)
    expect(w.postMessage.mock.calls[0]![0]).toMatchObject({ channel: CHANNEL, text: 'All clear.' })
    expect(threadsOf(w.postMessage)).toEqual([undefined])
  })

  it('opens a long answer in the channel and continues it in the thread', async () => {
    const w = world()
    const paragraph = `${'word '.repeat(500).trim()}\n\n`
    await w.finish(paragraph.repeat(12))
    const threads = threadsOf(w.postMessage)
    expect(threads.length).toBeGreaterThan(1)
    expect(threads[0]).toBeUndefined()
    expect(new Set(threads.slice(1))).toEqual(new Set([ROOT]))
  })

  it('opens with a card that needs a person and puts the answer under it', async () => {
    const w = world()
    await w.conn.postBlocks(CHANNEL, [], 'Allow this?', w.thread)
    await w.apply({ kind: 'post', text: 'Draft created.' })
    await w.finish('Draft created.')
    expect(threadsOf(w.postMessage)).toEqual([undefined, ROOT])
  })

  it('keeps the last thing said when the run ends on a tool call', async () => {
    const w = world()
    await w.apply({ kind: 'post', text: 'Filed the report.' })
    await w.finish('')
    expect(w.postMessage.mock.calls[0]![0]).toMatchObject({ text: 'Filed the report.' })
  })

  it('opens with the failure notice, which a failed run writes last', async () => {
    const w = world()
    await w.apply({ kind: 'post', text: 'Let me check.' })
    await w.apply({ kind: 'post', text: '⚠️ Agent failed to respond', attributed: false })
    await w.finish('')
    expect(w.postMessage).toHaveBeenCalledTimes(1)
    expect(w.postMessage.mock.calls[0]![0]).toMatchObject({ text: '⚠️ Agent failed to respond' })
  })

  it('posts nothing when the run said nothing', async () => {
    const w = world()
    await w.finish('')
    expect(w.postMessage).not.toHaveBeenCalled()
  })

  it('brings a person’s reply under the post back to the run’s session', async () => {
    const w = world()
    await w.finish('All clear.')
    const reply = { channel: CHANNEL, thread: ROOT, isDm: true } as NormalizedMessage
    await w.conn.prepareInboundMessage(reply)
    expect(reply.thread).toBe(w.thread)
    await w.conn.postMessage(CHANNEL, 'Sure.', reply.thread)
    expect(threadsOf(w.postMessage)).toEqual([undefined, ROOT])
  })
})
