// The daemon holds a thread for a fire that posts its reply, instead of posting an anchor.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Daemon } from '../src/daemon.js'
import type { NormalizedMessage } from '../src/messages/normalized.js'
import { fakeSlackAppFactory } from './fakes/slack-app.js'

const AGENT = 'bot-a'
const INTEGRATION = 'int-bot-a'
const CHANNEL = 'C1'

function writeAgent(root: string): void {
  const dir = join(root, 'agents', AGENT)
  const runtimes = { claude: { command: 'node', args: ['unused'] } }
  const agent = {
    id: AGENT,
    name: AGENT,
    status: 'active',
    runtime: 'claude',
    workspace: { mode: 'from-scratch', path: join(dir, 'workspace') },
    integrations: [{ id: INTEGRATION, platform: 'slack', config: { botToken: 'xoxb', appToken: 'xapp' } }]
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(root, 'config.json'), JSON.stringify({ version: 1, controlPlane: { enabled: false }, runtimes }))
  writeFileSync(join(dir, 'agent.json'), JSON.stringify(agent))
}

it.each([
  { replyAsPost: true, anchors: 0, reservedThread: { quietText: '⏰ Quiet check: nothing to report' } },
  { replyAsPost: false, anchors: 1, reservedThread: undefined }
])('posts $anchors anchors when replyAsPost is $replyAsPost', async ({ replyAsPost, anchors, reservedThread }) => {
  const root = mkdtempSync(join(tmpdir(), 'ac-reply-as-post-'))
  writeAgent(root)
  const postMessage = vi.fn(async () => ({ ts: '1800000000.000100' }))
  const daemon = new Daemon({
    root,
    slackAppFactory: (options) => {
      const app = fakeSlackAppFactory()(options)
      return { ...app, client: { ...app.client, chat: { ...app.client.chat, postMessage } } } as never
    }
  })
  await daemon.start()
  const inner = daemon as never as Record<string, any>
  const dispatch = (inner.dispatch = vi.fn(async (_agentId: string, _msg: NormalizedMessage) => 'session-1'))
  const fire = { msgId: 'cron:1', platform: 'slack', channel: CHANNEL, text: 'Look', source: 'cron', replyAsPost }

  await inner.fireTrigger(AGENT, fire, { channel: CHANNEL, integrationId: INTEGRATION }, '⏰ Quiet check\nLook', 'cron')

  expect(postMessage).toHaveBeenCalledTimes(anchors)
  expect(dispatch.mock.calls[0]?.[1].thread).toMatch(/^\d+\.\d{6}$/)
  expect(dispatch.mock.calls[0]?.[1].reservedThread).toEqual(reservedThread)
  await daemon.stop()
  rmSync(root, { recursive: true, force: true })
})
