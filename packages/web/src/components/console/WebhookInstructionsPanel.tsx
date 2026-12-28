'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { canReplyAsPost, ReplyShowsField } from '@/components/console/ReplyShowsField'
import {
  storedTarget,
  TargetChannelField,
  targetInput,
  useTargetOptions,
  type Target
} from '@/components/console/TargetChannelField'
import { Button } from '@/components/ui'
import { updateWebhook, type HookDto } from '@/lib/api'

/** Edit what a generic webhook's agent does with each delivery and where it posts; empty instructions restore payload-as-instruction. */
export function WebhookInstructionsPanel({ hook, onDone }: { hook: HookDto; onDone: (updated?: HookDto) => void }) {
  const t = useTranslations('Agents.detail.integrations')
  const tc = useTranslations('Common.actions')
  const [draft, setDraft] = useState(hook.instructions ?? '')
  const [target, setTarget] = useState<Target>(storedTarget(hook))
  const targetOptions = useTargetOptions(hook.agentId ?? '')
  const [replyAsPost, setReplyAsPost] = useState(hook.replyAsPost ?? false)
  const offersReplyAsPost = canReplyAsPost(target, targetOptions)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const save = async () => {
    if (saving) return
    setSaving(true)
    setErr(null)
    try {
      onDone(
        await updateWebhook(hook, {
          instructions: draft,
          ...targetInput(target, targetOptions),
          replyAsPost: offersReplyAsPost && replyAsPost
        })
      )
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setSaving(false)
    }
  }
  return (
    <div className="border-t border-(--border-subtle) bg-(--surface-app) px-[14px] py-3">
      <textarea
        className="inp min-h-15 w-full resize-y px-3 py-2 leading-[1.5]"
        rows={4}
        maxLength={8000}
        aria-label={t('webhookInstructions')}
        placeholder={t('webhookInstructionsPlaceholder')}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        autoFocus
      />
      <TargetChannelField
        agentId={hook.agentId ?? ''}
        value={target}
        onChange={setTarget}
        hint={t('webhookTargetHint')}
        className="mt-3"
      />
      {offersReplyAsPost && <ReplyShowsField value={replyAsPost} onChange={setReplyAsPost} className="mt-3" />}
      {err && <div className="mt-2 font-sans text-[12px] font-normal leading-[1.5] text-(--status-error)">{err}</div>}
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onDone()}>
          {tc('cancel')}
        </Button>
        <Button onClick={() => void save()} className={saving ? 'cursor-default opacity-50' : undefined}>
          {tc('save')}
        </Button>
      </div>
    </div>
  )
}
