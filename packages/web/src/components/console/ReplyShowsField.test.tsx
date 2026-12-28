// @vitest-environment happy-dom
// Schedules and webhooks offer to post only their reply, where the target's platform can hold a thread for it.
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { CronDto, HookDto } from '@/lib/api'

const agent = (id: string, canEdit: boolean) => ({
  id,
  name: id,
  displayName: null,
  icon: null,
  runtime: 'claude',
  canEdit,
  canManageSharing: canEdit
})

vi.mock('@/lib/profile', () => ({ useProfile: () => ({ me: { id: 'user-1' } }) }))
vi.mock('@/lib/data-context', () => ({
  useConsoleData: () => ({
    agents: [agent('acme-editor', true), agent('acme-chat', false)],
    integrations: [],
    members: [],
    serviceAccounts: [],
    saveCron: vi.fn(),
    saveSharing: vi.fn()
  })
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
// The form's background lookups stay pending; nothing here depends on them.
vi.stubGlobal(
  'fetch',
  vi.fn(() => new Promise<Response>(() => undefined))
)

const AddCronModal = (await import('./modals/AddCronModal')).default
const { WebhookInstructionsPanel } = await import('./WebhookInstructionsPanel')

let root: Root | undefined
let host: HTMLDivElement | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  host?.remove()
  root = undefined
})

async function render(form: ReactElement) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(form))
}

const schedule = (targetPlatform: string): CronDto => ({
  id: 'cron-1',
  orgId: 'org-1',
  agentId: 'acme-editor',
  name: 'Morning brief',
  schedule: '0 9 * * 1',
  timezone: 'UTC',
  targetPlatform,
  targetChannel: 'C1',
  targetIntegrationId: null,
  trigger: 'Write the brief',
  enabled: true,
  until: null,
  lastRunAt: null,
  createdBy: null,
  createdAt: '2026-01-01T00:00:00Z',
  lastModifiedBy: null,
  lastModifiedAt: '2026-01-01T00:00:00Z',
  visibility: 'org',
  sharedWith: [],
  canEdit: true,
  canManageSharing: true,
  replyAsPost: true
})

const webhook = (targetPlatform: string) =>
  ({ id: 'hook-1', agentId: 'acme-editor', targetPlatform, targetChannel: 'C1', replyAsPost: true }) as HookDto

const done = () => undefined
const chosen = () => host!.querySelector('[aria-label="Reply shows"] [aria-checked="true"]')?.textContent

it.each([
  { form: 'schedule', slack: <AddCronModal cron={schedule('slack')} onClose={done} /> },
  { form: 'webhook', slack: <WebhookInstructionsPanel hook={webhook('slack')} onDone={done} /> }
])('shows the stored choice in a $form that posts to Slack', async ({ slack }) => {
  await render(slack)

  expect(chosen()).toBe('As the post')
})

it.each([
  { form: 'schedule', other: <AddCronModal cron={schedule('mattermost')} onClose={done} /> },
  { form: 'webhook', other: <WebhookInstructionsPanel hook={webhook('mattermost')} onDone={done} /> }
])('hides the choice in a $form that posts where no thread can be held', async ({ other }) => {
  await render(other)

  expect(chosen()).toBeUndefined()
})
